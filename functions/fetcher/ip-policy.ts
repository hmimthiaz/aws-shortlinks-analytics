import { BlockList, isIP } from 'node:net'

const BLOCKED_V4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

const BLOCKED_V6_RANGES: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]

function buildList(ranges: Array<[string, number]>, type: 'ipv4' | 'ipv6'): BlockList {
  const list = new BlockList()
  for (const [net, prefix] of ranges) list.addSubnet(net, prefix, type)
  return list
}

const BLOCKED_V4 = buildList(BLOCKED_V4_RANGES, 'ipv4')
const BLOCKED_V6 = buildList(BLOCKED_V6_RANGES, 'ipv6')
const GLOBAL_UNICAST_V6 = buildList([['2000::', 3]], 'ipv6')

export function isPublicAddress(ip: string): boolean {
  const version = isIP(ip)
  if (version === 4) return !BLOCKED_V4.check(ip, 'ipv4')
  if (version === 6) {
    return GLOBAL_UNICAST_V6.check(ip, 'ipv6') && !BLOCKED_V6.check(ip, 'ipv6')
  }
  return false
}
