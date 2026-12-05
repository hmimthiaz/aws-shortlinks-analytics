const LOOK_ALIKES: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  l: 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
}

const EXACT_ENTRY = /^=[a-z0-9]+$/
const PLAIN_ENTRY = /^[a-z0-9*]+$/

export interface BlockedList {
  readonly size: number
}

interface CompiledList extends BlockedList {
  readonly matchers: readonly ((stripped: string, canonical: string) => boolean)[]
}

function strip(code: string): string {
  return code.toLowerCase().replace(/[-_]/g, '')
}

export function canonicalCode(code: string): string {
  return strip(code).replace(/[0-9l]/g, (c) => LOOK_ALIKES[c] ?? c)
}

function invalid(entry: string, reason: string): Error {
  return new Error(`Invalid blocked code entry "${entry}": ${reason}`)
}

function compileEntry(entry: string): (stripped: string, canonical: string) => boolean {
  if (entry.startsWith('/') && entry.endsWith('/') && entry.length > 1) {
    const source = entry.slice(1, -1)
    if (source === '') throw invalid(entry, 'the regex is empty')
    let re: RegExp
    try {
      re = new RegExp(source)
    } catch {
      throw invalid(entry, 'the regex does not compile')
    }
    return (stripped, canonical) => re.test(stripped) || re.test(canonical)
  }
  if (entry.startsWith('=')) {
    if (!EXACT_ENTRY.test(entry))
      throw invalid(entry, 'an exact entry is = followed by letters or digits')
    const exact = canonicalCode(entry.slice(1))
    return (_stripped, canonical) => canonical === exact
  }
  if (!PLAIN_ENTRY.test(entry) || !/[a-z0-9]/.test(entry)) {
    throw invalid(entry, 'use lowercase letters, digits and * with at least one letter or digit')
  }
  if (entry.includes('*')) {
    const pattern = entry.split('*').map(canonicalCode).join('.*')
    const re = new RegExp(`^${pattern}$`)
    return (_stripped, canonical) => re.test(canonical)
  }
  const part = canonicalCode(entry)
  return (_stripped, canonical) => canonical.includes(part)
}

export function compileBlockedCodes(entries: readonly string[]): BlockedList {
  if (entries.length === 0) throw new Error('The blocked codes list is empty')
  const matchers = entries.map(compileEntry)
  const list: CompiledList = { size: matchers.length, matchers }
  return list
}

export function isBlockedCode(list: BlockedList, code: string): boolean {
  const stripped = strip(code)
  const canonical = canonicalCode(code)
  return (list as CompiledList).matchers.some((match) => match(stripped, canonical))
}
