import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { canonicalCode, compileBlockedCodes, isBlockedCode } from '../src/shared/blocked-codes.js'

const list = compileBlockedCodes([
  'paypal',
  '=cbd',
  'visa*',
  '*visa',
  'uae*fine',
  '/(^|[^e])rapist/',
  'bet365',
  '=o365',
  'instal',
])

describe('blocked codes', () => {
  it.each(['paypal', 'pay-pal', 'p4ypal', 'paypa1', 'paypai', 'my_paypal_refund'])(
    'blocks %s',
    (c) => expect(isBlockedCode(list, c)).toBe(true),
  )
  it.each(['bet365', 'bet-365', 'o365'])('entries with digits match %s', (c) =>
    expect(isBlockedCode(list, c)).toBe(true),
  )
  it('mixed 1/l look-alikes', () => expect(isBlockedCode(list, '1nsta11')).toBe(true))
  it.each(['cbd', 'c-b-d', 'c8d'])('exact blocks %s', (c) =>
    expect(isBlockedCode(list, c)).toBe(true),
  )
  it.each(['cbdoil', 'mycbd'])('exact allows %s', (c) => expect(isBlockedCode(list, c)).toBe(false))
  it('start/end', () => {
    expect(isBlockedCode(list, 'visa-status')).toBe(true)
    expect(isBlockedCode(list, 'golden-visa')).toBe(true)
    expect(isBlockedCode(list, 'advisable')).toBe(false)
  })
  it('wildcard', () => expect(isBlockedCode(list, 'uae-traffic-fine')).toBe(true))
  it('regex', () => {
    expect(isBlockedCode(list, 'rapist')).toBe(true)
    expect(isBlockedCode(list, 'therapist')).toBe(false)
  })
  it('canonicalCode', () => expect(canonicalCode('P4y-Pa1')).toBe('paypai'))
  it.each(['', '=', '*', '=a*', 'Bad', 'a b', '/[/', '//'])('rejects %j', (e) =>
    expect(() => compileBlockedCodes([e])).toThrow(/Invalid blocked code entry/),
  )
  it('rejects empty list', () => expect(() => compileBlockedCodes([])).toThrow(/empty/))
  it('reports the size', () => expect(list.size).toBe(9))
  it('every entry in the example file compiles', () => {
    const file = JSON.parse(readFileSync('config/blocked-codes.example.json', 'utf8')) as {
      groups: Record<string, string[]>
    }
    const entries = Object.values(file.groups).flat()
    expect(compileBlockedCodes(entries).size).toBe(entries.length)
  })
  it.each(['app1e-pay', '4pple-pay', 'apple-pay'])('regex /^app[li]e/ blocks %s', (c) =>
    expect(isBlockedCode(compileBlockedCodes(['/^app[li]e/']), c)).toBe(true),
  )
  it('regex /^app[li]e/ allows pineapple', () =>
    expect(isBlockedCode(compileBlockedCodes(['/^app[li]e/']), 'pineapple')).toBe(false))
  it('every example regex blocks its plain and look-alike spelling', () => {
    const file = JSON.parse(readFileSync('config/blocked-codes.example.json', 'utf8')) as {
      groups: Record<string, string[]>
    }
    const regexes = Object.values(file.groups)
      .flat()
      .filter((e) => e.startsWith('/'))
    const all = compileBlockedCodes(regexes)
    expect(isBlockedCode(all, 'cityhall')).toBe(true)
    expect(isBlockedCode(all, 'c1tyhall')).toBe(true)
    expect(isBlockedCode(all, 'citycounci1')).toBe(true)
    expect(isBlockedCode(all, 'apple-pay')).toBe(true)
  })
})
