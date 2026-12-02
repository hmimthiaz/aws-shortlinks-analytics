import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { deployConfigSchema, type DeployConfig } from './schema.js'

export const DEFAULT_CONFIG_PATH = 'config/deploy.json'

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SHORTLINKS_CONFIG ?? DEFAULT_CONFIG_PATH)
}

export function loadConfig(path = configPath()): DeployConfig {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(
      `Cannot read deploy config ${path}: ${reason}. Copy config/deploy.example.json to config/deploy.json and fill it in.`,
      { cause: error },
    )
  }
  const result = deployConfigSchema.safeParse(raw)
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    )
    throw new Error(`Invalid deploy config ${path}:\n${lines.join('\n')}`)
  }
  return result.data
}
