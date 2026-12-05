import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { configPath, loadConfig } from '../config/load.js'
import { checkAccount } from './aws-account.js'
import { livePreflightDeps, mcpPreflight, shouldPreflight } from './mcp-preflight.js'

export function assertSafeCdkArgs(args: string[], path: string = configPath()): void {
  if (args.some((arg) => arg === '--profile' || arg.startsWith('--profile='))) {
    throw new Error(`Do not pass --profile; the profile comes only from awsProfile in ${path}.`)
  }
  if (args[0] === 'bootstrap' && args.some((arg) => arg.startsWith('aws://'))) {
    throw new Error(
      `Do not pass aws:// environments to bootstrap; the account and regions come from ${path}.`,
    )
  }
}

export function cdkArgs(command: string[], profile: string): string[] {
  return profile ? [...command, '--profile', profile] : [...command]
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.error('Usage: tsx scripts/cdk.ts <cdk command and options>')
    process.exit(1)
  }
  assertSafeCdkArgs(args)
  const config = loadConfig()
  await checkAccount(config.awsProfile, config.expectedAccountId)
  if (shouldPreflight(config, args)) await mcpPreflight(config, livePreflightDeps(config))
  const result = spawnSync('pnpm', ['exec', 'cdk', ...cdkArgs(args, config.awsProfile)], {
    stdio: 'inherit',
  })
  process.exit(result.status ?? 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
