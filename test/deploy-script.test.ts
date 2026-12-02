import { describe, expect, it } from 'vitest'
import { assertUnambiguousCredentials, checkAccount } from '../scripts/aws-account.js'
import { cdkArgs } from '../scripts/cdk.js'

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
})

describe('checkAccount', () => {
  const saved = process.env.AWS_ACCESS_KEY_ID
  delete process.env.AWS_ACCESS_KEY_ID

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
  it('rejects when the account is unknown', async () => {
    await expect(
      checkAccount('test-profile', '111111111111', () => Promise.resolve(undefined)),
    ).rejects.toThrow('Could not determine the AWS account')
  })

  if (saved !== undefined) process.env.AWS_ACCESS_KEY_ID = saved
})
