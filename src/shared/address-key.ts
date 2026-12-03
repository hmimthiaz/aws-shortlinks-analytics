import { createHmac } from 'node:crypto'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'

export function addressDigest(key: string, emailNorm: string): string {
  return createHmac('sha256', key).update(emailNorm, 'utf8').digest('base64url')
}

export type LoadAddressKey = () => Promise<string>

type Send = (command: GetSecretValueCommand) => Promise<{ SecretString?: string }>

export function createAddressKeyLoader(secretId: string, send?: Send): LoadAddressKey {
  const sender: Send = send ?? ((command) => client().send(command))
  let cached: Promise<string> | undefined
  return () => {
    if (!cached) {
      const pending = sender(new GetSecretValueCommand({ SecretId: secretId })).then((out) => {
        if (!out.SecretString) throw new Error('Address key secret is empty')
        return out.SecretString
      })
      cached = pending
      pending.catch(() => {
        if (cached === pending) cached = undefined
      })
    }
    return cached
  }
}

let sharedClient: SecretsManagerClient | undefined
function client(): SecretsManagerClient {
  sharedClient ??= new SecretsManagerClient({ maxAttempts: 3 })
  return sharedClient
}
