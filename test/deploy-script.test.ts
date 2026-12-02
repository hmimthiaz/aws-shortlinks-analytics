import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertUnambiguousCredentials, checkAccount } from '../scripts/aws-account.js'
import { assertSafeCdkArgs, cdkArgs } from '../scripts/cdk.js'

const CONFIG = 'test/fixtures/deploy.json'

beforeEach(() => {
  for (const name of [
    'AWS_ACCESS_KEY_ID',
    'AWS_PROFILE',
    'AWS_DEFAULT_PROFILE',
    'SHORTLINKS_CONFIG',
  ]) {
    vi.stubEnv(name, undefined)
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('assertSafeCdkArgs', () => {
  it('rejects a user-supplied --profile in either form', () => {
    expect(() => assertSafeCdkArgs(['deploy', '--profile', 'other'], CONFIG)).toThrow(
      `Do not pass --profile; the profile comes only from awsProfile in ${CONFIG}`,
    )
    expect(() => assertSafeCdkArgs(['diff', '--profile=other'], CONFIG)).toThrow(
      'Do not pass --profile',
    )
  })
  it('rejects explicit aws:// environments for bootstrap', () => {
    expect(() => assertSafeCdkArgs(['bootstrap', 'aws://111111111111/us-east-1'], CONFIG)).toThrow(
      `Do not pass aws:// environments to bootstrap; the account and regions come from ${CONFIG}`,
    )
  })
  it('allows ordinary commands', () => {
    expect(() => assertSafeCdkArgs(['deploy', '--all'], CONFIG)).not.toThrow()
    expect(() => assertSafeCdkArgs(['bootstrap'], CONFIG)).not.toThrow()
  })
})

describe('cdkArgs', () => {
  it('adds no profile flag for an empty profile', () => {
    expect(cdkArgs(['deploy', '--all'], '')).toEqual(['deploy', '--all'])
  })
  it('appends --profile when set', () => {
    expect(cdkArgs(['deploy', '--all'], 'test-profile')).toEqual([
      'deploy',
      '--all',
      '--profile',
      'test-profile',
    ])
  })
})

describe('assertUnambiguousCredentials', () => {
  it('throws when keys and a config profile are both set', () => {
    expect(() => assertUnambiguousCredentials('test-profile', { AWS_ACCESS_KEY_ID: 'x' })).toThrow(
      'Both AWS_ACCESS_KEY_ID and a profile are set',
    )
  })
  it('throws when keys and AWS_PROFILE are both set', () => {
    expect(() =>
      assertUnambiguousCredentials('', { AWS_ACCESS_KEY_ID: 'x', AWS_PROFILE: 'p' }),
    ).toThrow('Both AWS_ACCESS_KEY_ID and a profile are set')
  })
  it('passes with keys only', () => {
    expect(() => assertUnambiguousCredentials('', { AWS_ACCESS_KEY_ID: 'x' })).not.toThrow()
  })
  it('passes with a profile only', () => {
    expect(() => assertUnambiguousCredentials('test-profile', {})).not.toThrow()
  })
  it('throws when AWS_DEFAULT_PROFILE differs from AWS_PROFILE and no config profile is set', () => {
    const env = { SHORTLINKS_CONFIG: CONFIG, AWS_DEFAULT_PROFILE: 'a', AWS_PROFILE: 'b' }
    expect(() => assertUnambiguousCredentials('', env)).toThrow(
      'AWS_DEFAULT_PROFILE is set and differs from AWS_PROFILE',
    )
    expect(() => assertUnambiguousCredentials('', env)).toThrow('deploy.json')
    expect(() => assertUnambiguousCredentials('', { AWS_DEFAULT_PROFILE: 'a' })).toThrow(
      'AWS_DEFAULT_PROFILE',
    )
  })
  it('passes when AWS_DEFAULT_PROFILE matches AWS_PROFILE or a config profile is set', () => {
    expect(() =>
      assertUnambiguousCredentials('', { AWS_DEFAULT_PROFILE: 'a', AWS_PROFILE: 'a' }),
    ).not.toThrow()
    expect(() =>
      assertUnambiguousCredentials('test-profile', { AWS_DEFAULT_PROFILE: 'a' }),
    ).not.toThrow()
  })
})

describe('checkAccount', () => {
  it('resolves when accounts match', async () => {
    await expect(
      checkAccount('test-profile', '111111111111', () => Promise.resolve('111111111111')),
    ).resolves.toBeUndefined()
  })
  it('rejects on mismatch naming both accounts', async () => {
    const result = checkAccount('test-profile', '111111111111', () =>
      Promise.resolve('222222222222'),
    )
    await expect(result).rejects.toThrow('222222222222')
    await expect(result).rejects.toThrow('111111111111')
  })
  it('names the actual config path on mismatch', async () => {
    vi.stubEnv('SHORTLINKS_CONFIG', CONFIG)
    await expect(
      checkAccount('test-profile', '111111111111', () => Promise.resolve('222222222222')),
    ).rejects.toThrow('test/fixtures/deploy.json expects 111111111111')
  })
  it('rejects when the account is unknown', async () => {
    await expect(
      checkAccount('test-profile', '111111111111', () => Promise.resolve(undefined)),
    ).rejects.toThrow('Could not determine the AWS account')
  })
})
