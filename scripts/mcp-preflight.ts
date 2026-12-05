import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb'
import { DescribeSecretCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from '../lib/naming.js'
import { linkKey } from '../src/shared/link-item.js'

export type LinkState = 'none' | 'purged' | 'recoverable' | 'live'

export interface PreflightDeps {
  linkState: (code: string) => Promise<LinkState>
  secretExists: (name: string) => Promise<boolean>
}

export function linkStateOf(item: { status?: string; deletedAt?: string } | undefined): LinkState {
  if (!item) return 'none'
  if (item.status === 'removed') return 'purged'
  if (item.deletedAt) return 'recoverable'
  return 'live'
}

export function shouldPreflight(config: DeployConfig, args: string[]): boolean {
  return config.mcpEnabled && (args[0] === 'deploy' || args[0] === 'diff')
}

function waitText(config: DeployConfig): string {
  const hour = String(config.limits.cleanupHourLocal).padStart(2, '0')
  const days = config.limits.deletedLinkRecoveryDays
  return `Wait until the daily cleanup purges it: at ${hour}:00 ${config.timeZone}, once it has been deleted for ${days} days (lower limits.deletedLinkRecoveryDays, minimum 1, and deploy to wait less). Then deploy again.`
}

export async function mcpPreflight(config: DeployConfig, deps: PreflightDeps): Promise<void> {
  const names = siteNames(config.stackSlug)
  const problems: string[] = []
  const state = await deps.linkState('mcp')
  if (state === 'live') {
    problems.push(
      `An mcp short link exists. With MCP on, https://${config.domain}/mcp shows the MCP page instead. Delete that link in the app (make a new one for its destination), then ${waitText(config).replace(/^Wait/, 'wait')}`,
    )
  } else if (state === 'recoverable') {
    problems.push(`The mcp short link is deleted but can still be restored. ${waitText(config)}`)
  }
  for (const name of [names.mcpOriginSecret, names.mcpTokenSecret]) {
    if (!(await deps.secretExists(name))) {
      problems.push(
        `Secret ${name} is missing. Create it as in docs/deploy/21-mcp.md, then deploy again.`,
      )
    }
  }
  if (problems.length > 0) throw new Error(problems.join('\n'))
}

function isNamed(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name
}

export function livePreflightDeps(
  config: DeployConfig,
  sends: {
    dynamo?: (c: GetCommand) => Promise<{ Item?: unknown }>
    secrets?: (c: DescribeSecretCommand) => Promise<unknown>
  } = {},
): PreflightDeps {
  const names = siteNames(config.stackSlug)
  const clientConfig = {
    region: config.region,
    ...(config.awsProfile ? { profile: config.awsProfile } : {}),
  }
  const dynamo =
    sends.dynamo ??
    ((c: GetCommand) => DynamoDBDocumentClient.from(new DynamoDBClient(clientConfig)).send(c))
  const secrets =
    sends.secrets ?? ((c: DescribeSecretCommand) => new SecretsManagerClient(clientConfig).send(c))
  return {
    linkState: async (code) => {
      try {
        const result = await dynamo(
          new GetCommand({
            TableName: names.table,
            Key: linkKey(code),
            ConsistentRead: true,
            ProjectionExpression: '#s, deletedAt',
            ExpressionAttributeNames: { '#s': 'status' },
          }),
        )
        return linkStateOf(result.Item as { status?: string; deletedAt?: string } | undefined)
      } catch (error) {
        if (isNamed(error, 'ResourceNotFoundException')) return 'none'
        throw error
      }
    },
    secretExists: async (name) => {
      try {
        await secrets(new DescribeSecretCommand({ SecretId: name }))
        return true
      } catch (error) {
        if (isNamed(error, 'ResourceNotFoundException')) return false
        throw error
      }
    },
  }
}
