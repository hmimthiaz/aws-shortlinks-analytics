import { pathToFileURL } from 'node:url'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb'
import { loadConfig } from '../config/load.js'
import { siteNames } from '../lib/naming.js'
import { isValidCustomCode, normalizeCode } from '../src/shared/link-code.js'
import { linkKey } from '../src/shared/link-item.js'
import { checkAccount } from './aws-account.js'

export interface PutLinkArgs {
  code: string
  destination: string
}

export const MAX_DESTINATION_LENGTH = 2048

export function parsePutLinkArgs(args: string[], domain: string): PutLinkArgs {
  const [input, url, ...rest] = args
  if (input === undefined || url === undefined || rest.length > 0) {
    throw new Error('Usage: pnpm run link:put <code> <http(s) URL>')
  }
  const code = normalizeCode(input)
  if (!isValidCustomCode(code)) {
    throw new Error(
      `Invalid code "${input}": 3-50 lowercase letters, digits, single - or _ between them, not a reserved word.`,
    )
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Destination must be an http(s) URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Destination must be an http(s) URL.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Destination must not contain a username or password.')
  }
  if (parsed.href.length > MAX_DESTINATION_LENGTH) {
    throw new Error(`Destination must be at most ${MAX_DESTINATION_LENGTH} characters.`)
  }
  if (parsed.hostname === domain.toLowerCase()) {
    throw new Error(`Destination must not point at ${domain} (redirect loop).`)
  }
  return { code, destination: parsed.href }
}

async function main(): Promise<void> {
  const config = loadConfig()
  const { code, destination } = parsePutLinkArgs(process.argv.slice(2), config.domain)
  await checkAccount(config.awsProfile, config.expectedAccountId)
  const client = DynamoDBDocumentClient.from(
    new DynamoDBClient({
      region: config.region,
      ...(config.awsProfile ? { profile: config.awsProfile } : {}),
    }),
  )
  try {
    await client.send(
      new PutCommand({
        TableName: siteNames(config.domain).table,
        Item: {
          ...linkKey(code),
          code,
          destination,
          status: 'active',
          ownerId: 'seed-script',
          createdAt: new Date().toISOString(),
        },
        ConditionExpression: 'attribute_not_exists(pk)',
      }),
    )
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      console.error(`Code ${code} already exists (codes are never reused).`)
      process.exit(1)
    }
    throw error
  }
  console.log(`Created ${code}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
