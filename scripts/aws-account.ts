import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts'
import { configPath } from '../config/load.js'

export type GetAccount = (profile: string) => Promise<string | undefined>

export const stsGetAccount: GetAccount = async (profile) => {
  const client = new STSClient({ region: 'us-east-1', ...(profile ? { profile } : {}) })
  const identity = await client.send(new GetCallerIdentityCommand({}))
  return identity.Account
}

export function assertUnambiguousCredentials(
  profile: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.AWS_ACCESS_KEY_ID && (profile || env.AWS_PROFILE)) {
    throw new Error(
      'Both AWS_ACCESS_KEY_ID and a profile are set; unset one so the account check and CDK use the same credentials.',
    )
  }
  if (!profile && env.AWS_DEFAULT_PROFILE && env.AWS_DEFAULT_PROFILE !== env.AWS_PROFILE) {
    throw new Error(
      `AWS_DEFAULT_PROFILE is set and differs from AWS_PROFILE, so the account check and CDK could use different profiles. Unset it, or set awsProfile in ${configPath(env)}.`,
    )
  }
}

export async function checkAccount(
  profile: string,
  expected: string,
  getAccount: GetAccount = stsGetAccount,
): Promise<void> {
  assertUnambiguousCredentials(profile)
  const actual = await getAccount(profile)
  if (actual === undefined) {
    throw new Error('Could not determine the AWS account for the current credentials.')
  }
  if (actual !== expected) {
    throw new Error(
      `AWS credentials are for account ${actual}, but ${configPath()} expects ${expected}. Check awsProfile.`,
    )
  }
}
