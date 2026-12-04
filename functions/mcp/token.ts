import { createHash, randomBytes } from 'node:crypto'
import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb'
import { DeleteCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import {
  ACCESS_TTL_SECONDS,
  MCP_SCOPE,
  REFRESH_TTL_MS,
  hashSecret,
  mcpResource,
  type AuthCode,
} from '../../src/shared/mcp-oauth.js'
import {
  authCodeKey,
  blockByEmailKey,
  blockBySubKey,
  grantKey,
} from '../../src/shared/table-keys.js'
import type { DocSend } from '../app/dynamo.js'
import { json } from '../app/http.js'
import { memberUnchangedCheck, type GrantStore } from '../app/grant-store.js'
import type { MemberItem, MemberStore } from '../app/member-store.js'
import type { McpSite } from './context.js'
import { oauthError, readForm, type McpResult } from './http.js'
import { BusyError, busyOnThrottle, type CapResult, type PreSignInCaps } from './limits.js'
import { formatRefreshToken, newRefreshSecret, signAccessToken } from './tokens.js'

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

function present(value: string | null): value is string {
  return value !== null && value.length > 0 && value.length <= MAX_PARAM_LENGTH
}

function codeForm(form: URLSearchParams): CodeForm | undefined {
  const code = form.get('code')
  const redirectUri = form.get('redirect_uri')
  const clientId = form.get('client_id')
  const codeVerifier = form.get('code_verifier')
  const resource = form.get('resource')
  if (code === null || !CODE.test(code)) return undefined
  if (codeVerifier === null || !CODE_VERIFIER.test(codeVerifier)) return undefined
  if (!present(redirectUri) || !present(clientId)) return undefined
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
    if (codes.includes('ThrottlingError')) return 'busy'
    if (codes.includes('ConditionalCheckFailed')) return 'refused'
    throw error
  }
}

async function consumeCode(deps: TokenDeps, code: string): Promise<AuthCode | undefined> {
  try {
    const out = await busyOnThrottle(
      deps.send(
        new DeleteCommand({
          TableName: deps.tableName,
          Key: authCodeKey(hashSecret(code)),
          ConditionExpression: 'attribute_exists(pk)',
          ReturnValues: 'ALL_OLD',
        }),
      ),
    )
    return out.Attributes as AuthCode | undefined
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return undefined
    throw error
  }
}

async function exchangeCode(form: CodeForm, deps: TokenDeps): Promise<McpResult> {
  const siteCap = await deps.caps.site('TOKEN')
  if (!siteCap.ok) return capRefused(siteCap)

  const code = await consumeCode(deps, form.code)
  if (!code) return invalidGrant()

  const grantCap = await deps.caps.grantHour(code.grantId)
  if (!grantCap.ok) return capRefused(grantCap)

  const now = deps.now()
  if (!codeBound(code, form, now)) return invalidGrant()

  const member = await deps.members.get(code.googleSub)
  if (!member || member.status !== 'active') return invalidGrant()

  const secret = newRefreshSecret(deps.random ?? randomBytes)
  const activated = await activate(
    deps,
    activation(deps.tableName, code, member, hashSecret(secret), now),
  )
  if (activated === 'busy') return busy()
  if (activated === 'refused') return invalidGrant()

  const key = await deps.loadTokenKey()
  const exp = Math.floor(now / 1000) + ACCESS_TTL_SECONDS
  const accessToken = signAccessToken(
    { g: code.grantId, s: code.googleSub, aud: mcpResource(deps.site.mcpHost), exp },
    key,
  )
  return json(200, {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: exp - Math.floor(now / 1000),
    refresh_token: formatRefreshToken(code.grantId, secret),
    scope: MCP_SCOPE,
  })
}

export async function token(event: APIGatewayProxyEventV2, deps: TokenDeps): Promise<McpResult> {
  const form = readForm(event)
  if (!form) return invalidRequest('The form could not be read.')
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
    case null:
    case '':
      return invalidRequest('grant_type is required.')
    default:
      return oauthError(400, 'unsupported_grant_type')
  }
}
