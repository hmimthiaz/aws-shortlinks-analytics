import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { loadConfig } from '../config/load.js'
import { checkAccount } from './aws-account.js'

export function cdkArgs(command: string[], profile: string): string[] {
  return profile ? [...command, '--profile', profile] : [...command]
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.error('Usage: tsx scripts/cdk.ts <cdk command and options>')
    process.exit(1)
  }
  const config = loadConfig()
  await checkAccount(config.awsProfile, config.expectedAccountId)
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
