import { createHash, randomBytes } from 'node:crypto'
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { MAX_CLIENT_ID_LENGTH } from './client-metadata.js'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import {
  ACCESS_TTL_SECONDS,
  MCP_SCOPE,
  PAST_REFRESH_HASHES,
  REFRESH_GRACE_MS,
  REFRESH_TTL_MS,
  hashSecret,
  mcpIssuer,
  mcpResource,
  type AuthCode,
  type GrantItem,
} from '../../src/shared/mcp-oauth.js'
import {
  authCodeKey,
  blockByEmailKey,
  blockBySubKey,
  grantKey,
} from '../../src/shared/table-keys.js'
import type { DocSend } from '../app/dynamo.js'
import { json } from '../app/http.js'
import { grantFenced, memberUnchangedCheck, type GrantStore } from '../app/grant-store.js'
import type { MemberItem, MemberStore } from '../app/member-store.js'
import type { McpSite } from './context.js'
import { oauthError, readForm, type McpResult } from './http.js'
import { BusyError, busyOnThrottle, type CapResult, type PreSignInCaps } from './limits.js'
import {
  accessTokenId,
  deriveNextSecret,
  formatRefreshToken,
  memberPseudonym,
  newRefreshSecret,
  parseRefreshToken,
  signAccessToken,
} from './tokens.js'

export interface TokenDeps {
  site: McpSite
  tableName: string
  send: DocSend
  caps: PreSignInCaps
  grants: Pick<GrantStore, 'get' | 'revoke'>
  members: Pick<MemberStore, 'get'>
  loadTokenKey: () => Promise<string>
  now: () => number
  random?: (n: number) => Buffer
}

const CODE = /^[A-Za-z0-9_-]{43}$/
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
const MAX_PARAM_LENGTH = 2048

const BUSY = 'Busy, try later.'
const busy = () => oauthError(503, 'temporarily_unavailable', BUSY)
const invalidGrant = () => oauthError(400, 'invalid_grant')
const invalidRequest = (description: string) => oauthError(400, 'invalid_request', description)
const capRefused = (cap: Extract<CapResult, { ok: false }>) =>
  oauthError(429, 'temporarily_unavailable', cap.message)

interface CodeForm {
  code: string
  redirectUri: string
  clientId: string
  codeVerifier: string
  resource?: string
}

function present(value: string | null, max = MAX_PARAM_LENGTH): value is string {
  return value !== null && value.length > 0 && value.length <= max
}

function codeForm(form: URLSearchParams): CodeForm | undefined {
  const code = form.get('code')
  const redirectUri = form.get('redirect_uri')
  const clientId = form.get('client_id')
  const codeVerifier = form.get('code_verifier')
  const resource = form.get('resource')
  if (code === null || !CODE.test(code)) return undefined
  if (codeVerifier === null || !CODE_VERIFIER.test(codeVerifier)) return undefined
  if (!present(redirectUri) || !present(clientId, MAX_CLIENT_ID_LENGTH)) return undefined
  if (resource !== null && !present(resource)) return undefined
  return { code, redirectUri, clientId, codeVerifier, ...(resource === null ? {} : { resource }) }
}

function s256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

function codeBound(code: AuthCode, form: CodeForm, now: number): boolean {
  return (
    code.expiresAt > now &&
    code.clientId === form.clientId &&
    code.redirectUri === form.redirectUri &&
    s256(form.codeVerifier) === code.codeChallenge &&
    (form.resource === undefined || form.resource === code.resource)
  )
}

function activation(
  tableName: string,
  code: AuthCode,
  codeHash: string,
  member: MemberItem,
  refreshHash: string,
  now: number,
) {
  const expiresAt = now + REFRESH_TTL_MS
  const values: Record<string, unknown> = {
    ':h': refreshHash,
    ':one': 1,
    ':exp': expiresAt,
    ':ttl': Math.ceil(expiresAt / 1000),
    ':iso': new Date(now).toISOString(),
    ':now': now,
    ':none': [],
    ':s': code.googleSub,
    ':joined': member.joinedAt,
  }
  let condition = 'attribute_not_exists(#rh) AND #gs = :s AND #ca >= :joined'
  if (member.mcpFenceAt !== undefined) {
    condition += ' AND #ca > :fence'
    values[':fence'] = member.mcpFenceAt
  }
  return new TransactWriteCommand({
    TransactItems: [
      {
        Update: {
          TableName: tableName,
          Key: grantKey(code.grantId),
          UpdateExpression:
            'SET #rh = :h, #rg = :one, #exp = :exp, #ttl = :ttl, #lu = :iso, #ra = :now, #past = :none',
          ConditionExpression: condition,
          ExpressionAttributeNames: {
            '#rh': 'refreshHash',
            '#rg': 'refreshGen',
            '#exp': 'expiresAt',
            '#ttl': 'ttl',
            '#lu': 'lastUsedAt',
            '#ra': 'rotatedAt',
            '#past': 'pastRefreshHashes',
            '#gs': 'googleSub',
            '#ca': 'createdAt',
          },
          ExpressionAttributeValues: values,
        },
      },
      memberUnchangedCheck(tableName, member),
      {
        ConditionCheck: {
          TableName: tableName,
          Key: blockBySubKey(code.googleSub),
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      },
      {
        ConditionCheck: {
          TableName: tableName,
          Key: blockByEmailKey(member.emailNorm),
          ConditionExpression: 'attribute_not_exists(pk)',
        },
      },
      {
        Delete: {
          TableName: tableName,
          Key: authCodeKey(codeHash),
          ConditionExpression: 'attribute_exists(pk)',
        },
      },
    ],
  })
}

type Activated = 'ok' | 'refused' | 'busy'

async function activate(deps: TokenDeps, command: TransactWriteCommand): Promise<Activated> {
  try {
    await deps.send(command)
    return 'ok'
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error
    const codes = error.CancellationReasons?.map((reason) => reason.Code) ?? []
    if (codes.includes('ThrottlingError') || codes.includes('TransactionConflict')) return 'busy'
    if (codes.includes('ConditionalCheckFailed')) return 'refused'
    throw error
  }
}

async function readCode(deps: TokenDeps, code: string): Promise<AuthCode | undefined> {
  const out = await busyOnThrottle(
    deps.send(
      new GetCommand({
        TableName: deps.tableName,
        Key: authCodeKey(hashSecret(code)),
        ConsistentRead: true,
      }),
    ),
  )
  return out.Item as AuthCode | undefined
}

async function exchangeCode(form: CodeForm, deps: TokenDeps): Promise<McpResult> {
  const code = await readCode(deps, form.code)
  const now = deps.now()
  if (!code || !codeBound(code, form, now)) return invalidGrant()

  const siteCap = await deps.caps.site('TOKEN')
  if (!siteCap.ok) return capRefused(siteCap)

  const grantCap = await deps.caps.grantHour(code.grantId)
  if (!grantCap.ok) return capRefused(grantCap)

  const member = await deps.members.get(code.googleSub)
  if (!member || member.status !== 'active') return invalidGrant()

  const key = await deps.loadTokenKey()
  const secret = newRefreshSecret(deps.random ?? randomBytes)
  const activated = await activate(
    deps,
    activation(deps.tableName, code, hashSecret(form.code), member, hashSecret(secret), now),
  )
  if (activated === 'busy') return busy()
  if (activated === 'refused') return invalidGrant()

  return issueTokens(deps.site, key, {
    grantId: code.grantId,
    googleSub: code.googleSub,
    clientId: code.clientId,
    generation: 1,
    secret,
    issuedAt: now,
    now,
  })
}

interface Issue {
  grantId: string
  googleSub: string
  clientId: string
  generation: number
  secret: string
  issuedAt: number
  now: number
}

function issueTokens(site: McpSite, key: string, issue: Issue): McpResult {
  const iat = Math.floor(issue.issuedAt / 1000)
  const exp = iat + ACCESS_TTL_SECONDS
  const accessToken = signAccessToken(
    {
      iss: mcpIssuer(site.mcpHost),
      sub: memberPseudonym(key, issue.googleSub),
      aud: mcpResource(site.mcpHost),
      exp,
      iat,
      jti: accessTokenId(key, issue.grantId, issue.generation),
      client_id: issue.clientId,
      grant_id: issue.grantId,
    },
    key,
  )
  return json(200, {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: exp - Math.floor(issue.now / 1000),
    refresh_token: formatRefreshToken(issue.grantId, issue.secret),
    scope: MCP_SCOPE,
  })
}

interface RefreshForm {
  grantId: string
  secret: string
  clientId: string
}

function rotation(
  tableName: string,
  grant: GrantItem,
  presented: string,
  nextHash: string,
  now: number,
) {
  const expiresAt = now + REFRESH_TTL_MS
  const past = [presented, ...(grant.pastRefreshHashes ?? [])].slice(0, PAST_REFRESH_HASHES)
  return new UpdateCommand({
    TableName: tableName,
    Key: grantKey(grant.grantId),
    UpdateExpression:
      'SET #rh = :nh, #past = :past, #rg = :g1, #ra = :now, #exp = :exp, #ttl = :ttl, #lu = :iso',
    ConditionExpression: '#rg = :g AND #rh = :h',
    ExpressionAttributeNames: {
      '#rh': 'refreshHash',
      '#past': 'pastRefreshHashes',
      '#rg': 'refreshGen',
      '#ra': 'rotatedAt',
      '#exp': 'expiresAt',
      '#ttl': 'ttl',
      '#lu': 'lastUsedAt',
    },
    ExpressionAttributeValues: {
      ':nh': nextHash,
      ':past': past,
      ':g1': grant.refreshGen + 1,
      ':g': grant.refreshGen,
      ':h': presented,
      ':now': now,
      ':exp': expiresAt,
      ':ttl': Math.ceil(expiresAt / 1000),
      ':iso': new Date(now).toISOString(),
    },
  })
}

async function rotated(deps: TokenDeps, command: UpdateCommand): Promise<boolean> {
  try {
    await busyOnThrottle(deps.send(command))
    return true
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false
    throw error
  }
}

function usable(grant: GrantItem | undefined, clientId: string, now: number): grant is GrantItem {
  return (
    grant !== undefined &&
    grant.expiresAt > now &&
    grant.refreshHash !== undefined &&
    grant.clientId === clientId
  )
}

async function revoked(deps: TokenDeps, grant: GrantItem): Promise<McpResult> {
  await busyOnThrottle(deps.grants.revoke(grant.grantId, grant.googleSub))
  return invalidGrant()
}

function graceRetry(
  grant: GrantItem,
  h: string,
  now: number,
): grant is GrantItem & { rotatedAt: number } {
  return (
    h === grant.pastRefreshHashes?.[0] &&
    grant.rotatedAt !== undefined &&
    now - grant.rotatedAt <= REFRESH_GRACE_MS
  )
}

async function settle(
  deps: TokenDeps,
  req: RefreshForm,
  grant: GrantItem,
  key: string,
  now: number,
  mayRotate: boolean,
): Promise<McpResult> {
  const h = hashSecret(req.secret)
  const past = grant.pastRefreshHashes ?? []
  const gen = grant.refreshGen
  const issue = (secret: string, generation: number, issuedAt: number) =>
    issueTokens(deps.site, key, {
      grantId: grant.grantId,
      googleSub: grant.googleSub,
      clientId: grant.clientId,
      generation,
      secret,
      issuedAt,
      now,
    })

  if (h === grant.refreshHash) {
    if (!mayRotate) return busy()
    const next = deriveNextSecret(key, grant.grantId, gen + 1, req.secret)
    if (await rotated(deps, rotation(deps.tableName, grant, h, hashSecret(next), now))) {
      return issue(next, gen + 1, now)
    }
    const fresh = await busyOnThrottle(deps.grants.get(grant.grantId))
    if (!usable(fresh, req.clientId, now)) return invalidGrant()
    return settle(deps, req, fresh, key, now, false)
  }
  if (graceRetry(grant, h, now)) {
    return issue(deriveNextSecret(key, grant.grantId, gen, req.secret), gen, grant.rotatedAt)
  }
  return past.includes(h) ? revoked(deps, grant) : invalidGrant()
}

function knownSecret(grant: GrantItem, secret: string): boolean {
  const h = hashSecret(secret)
  return h === grant.refreshHash || (grant.pastRefreshHashes ?? []).includes(h)
}

function replayed(grant: GrantItem, secret: string, now: number): boolean {
  const h = hashSecret(secret)
  return h !== grant.refreshHash && !graceRetry(grant, h, now)
}

async function refresh(req: RefreshForm, deps: TokenDeps): Promise<McpResult> {
  const warm = deps.caps.warm(req.grantId)
  if (warm && !warm.ok) return capRefused(warm)

  const grant = await busyOnThrottle(deps.grants.get(req.grantId))
  const now = deps.now()
  if (!usable(grant, req.clientId, now) || !knownSecret(grant, req.secret)) return invalidGrant()
  if (replayed(grant, req.secret, now)) return revoked(deps, grant)
  const grantCap = await deps.caps.grantHour(req.grantId)
  if (!grantCap.ok) return capRefused(grantCap)
  const siteCap = await deps.caps.site('TOKEN')
  if (!siteCap.ok) return capRefused(siteCap)

  const member = await deps.members.get(grant.googleSub)
  if (!member || member.status !== 'active' || grantFenced(grant.createdAt, member)) {
    return revoked(deps, grant)
  }

  const key = await deps.loadTokenKey()
  return settle(deps, req, grant, key, now, true)
}

export async function token(event: APIGatewayProxyEventV2, deps: TokenDeps): Promise<McpResult> {
  const form = readForm(event)
  if (!form) return invalidRequest('The form could not be read.')
  const resource = form.get('resource')
  if (resource !== null && resource !== mcpResource(deps.site.mcpHost)) {
    return oauthError(400, 'invalid_target')
  }
  const grantType = form.get('grant_type')
  switch (grantType) {
    case 'authorization_code': {
      const fields = codeForm(form)
      if (!fields) return invalidRequest('The token request is incomplete or malformed.')
      try {
        return await exchangeCode(fields, deps)
      } catch (error) {
        if (error instanceof BusyError) return busy()
        throw error
      }
    }
    case 'refresh_token': {
      const parsed = parseRefreshToken(form.get('refresh_token') ?? '')
      if (!parsed) return invalidGrant()
      const clientId = form.get('client_id')
      if (!present(clientId, MAX_CLIENT_ID_LENGTH)) return invalidRequest('client_id is required.')
      try {
        return await refresh({ ...parsed, clientId }, deps)
      } catch (error) {
        if (error instanceof BusyError) return busy()
        throw error
      }
    }
    case null:
    case '':
      return invalidRequest('grant_type is required.')
    default:
      return oauthError(400, 'unsupported_grant_type')
  }
}
