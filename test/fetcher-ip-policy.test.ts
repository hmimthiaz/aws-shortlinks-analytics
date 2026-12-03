import { describe, expect, it } from 'vitest'
import { isPublicAddress } from '../functions/fetcher/ip-policy.js'

const PUBLIC = [
  '8.8.8.8',
  '1.1.1.1',
  '11.0.0.1',
  '172.15.255.255',
  '172.32.0.1',
  '100.128.0.1',
  '198.20.0.1',
  '2606:4700:4700::1111',
  '2a00:1450:4001::200e',
  '2001:4860:4860::8888',
]

const BLOCKED_V4 = [
  '0.0.0.0',
  '0.1.2.3',
  '10.1.2.3',
  '100.64.0.1',
  '100.127.255.254',
  '127.0.0.1',
  '169.254.169.254',
  '172.16.0.1',
  '172.31.255.255',
  '192.0.0.1',
  '192.0.2.1',
  '192.88.99.1',
  '192.168.1.1',
  '198.18.0.1',
  '198.19.255.255',
  '198.51.100.7',
  '203.0.113.9',
  '224.0.0.1',
  '239.255.255.250',
  '240.0.0.1',
  '255.255.255.255',
]

const BLOCKED_V6 = [
  '::',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:8.8.8.8',
  '::127.0.0.1',
  '64:ff9b::808:808',
  '64:ff9b:1::1',
  '100::1',
  '2001::1',
  '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  '2001:db8::1',
  '2002:c000:204::1',
  'fc00::1',
  'fd00:ec2::254',
  'fe80::1',
  'FE80::1',
  'ff02::1',
]

const NOT_AN_ADDRESS = ['not-an-ip', '', '1.2.3', '[::1]']

describe('isPublicAddress', () => {
  it.each(PUBLIC)('allows %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true)
  })

  it.each(BLOCKED_V4)('refuses IPv4 %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false)
  })

  it.each(BLOCKED_V6)('refuses IPv6 %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false)
  })

  it.each(NOT_AN_ADDRESS)('refuses non-address %j', (ip) => {
    expect(isPublicAddress(ip)).toBe(false)
  })
})
