import {
  GetSecretValueCommand,
  ResourceNotFoundException,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager'

type Send = (command: GetSecretValueCommand) => Promise<{ SecretString?: string }>

const CACHE_MS = 300_000
// CloudFront sends one pinned version; accepting both stages lets the owner rotate without 403s.
const STAGES = ['AWSCURRENT', 'AWSPREVIOUS']

export function createOriginSecretsLoader(
  secretId: string,
  send?: Send,
  now: () => number = Date.now,
): () => Promise<string[]> {
  const sender: Send = send ?? ((command) => client().send(command))
  let cached: { values: Promise<string[]>; until: number } | undefined

  async function stageValue(stage: string): Promise<string | undefined> {
    try {
      const out = await sender(
        new GetSecretValueCommand({ SecretId: secretId, VersionStage: stage }),
      )
      return out.SecretString || undefined
    } catch (error) {
      if (error instanceof ResourceNotFoundException) return undefined
      throw error
    }
  }

  async function load(): Promise<string[]> {
    const values = await Promise.all(STAGES.map(stageValue))
    const found = values.filter((value): value is string => value !== undefined)
    if (found.length === 0) throw new Error('Origin secret has no value')
    return found
  }

  return () => {
    if (!cached || cached.until <= now()) {
      const pending = load()
      const entry = { values: pending, until: now() + CACHE_MS }
      cached = entry
      pending.catch(() => {
        if (cached === entry) cached = undefined
      })
    }
    return cached.values
  }
}

let sharedClient: SecretsManagerClient | undefined
function client(): SecretsManagerClient {
  sharedClient ??= new SecretsManagerClient({ maxAttempts: 3 })
  return sharedClient
}
