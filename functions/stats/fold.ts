import { isValidCode } from '../../src/shared/link-code.js'
import { dayTotalsKey, OTHER_KEY, TOP_KEYS, type DayTotals } from '../../src/shared/day-totals.js'

export interface CountRow {
  code: string
  dim: string
  key: string
  n: number
}

const DIMS = ['clicks', 'bots', 'countries', 'referrers', 'devices']

export function parseCountRow(cells: (string | undefined)[]): CountRow {
  const [code = '', dim = '', key = '', n = ''] = cells
  if (!isValidCode(code)) throw new Error(`Invalid code in count row: ${code}`)
  if (!DIMS.includes(dim)) throw new Error(`Unknown dim in count row: ${dim}`)
  if (!/^\d+$/.test(n)) throw new Error(`Invalid count in count row: ${n}`)
  return { code, dim, key, n: Number(n) }
}

export function topWithOther(
  counts: Record<string, number>,
  limit: number = TOP_KEYS,
): Record<string, number> {
  const ranked = Object.entries(counts)
    .filter(([key]) => key !== OTHER_KEY)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  if (ranked.length <= limit) return { ...counts }
  const result: Record<string, number> = {}
  for (const [key, n] of ranked.slice(0, limit)) result[key] = n
  let other = counts[OTHER_KEY] ?? 0
  for (const [, n] of ranked.slice(limit)) other += n
  result[OTHER_KEY] = other
  return result
}

type MapDim = 'countries' | 'referrers' | 'devices'

interface Accumulator {
  item: DayTotals
  maps: Record<MapDim, Record<string, number>>
}

export function foldDay(rows: CountRow[], date: string, updatedAt: string): DayTotals[] {
  const byCode = new Map<string, Accumulator>()
  for (const row of rows) {
    if (!isValidCode(row.code)) throw new Error(`Invalid code in count row: ${row.code}`)
    if (!DIMS.includes(row.dim)) throw new Error(`Unknown dim in count row: ${row.dim}`)
    let acc = byCode.get(row.code)
    if (!acc) {
      acc = {
        item: {
          ...dayTotalsKey(row.code, date),
          clicks: 0,
          bots: 0,
          countries: {},
          referrers: {},
          devices: {},
          updatedAt,
        },
        maps: { countries: {}, referrers: {}, devices: {} },
      }
      byCode.set(row.code, acc)
    }
    if (row.dim === 'clicks') acc.item.clicks = row.n
    else if (row.dim === 'bots') acc.item.bots = row.n
    else {
      const map = acc.maps[row.dim as MapDim]
      map[row.key] = (map[row.key] ?? 0) + row.n
    }
  }
  return [...byCode.keys()].sort().flatMap((code) => {
    const acc = byCode.get(code)
    if (!acc) return []
    acc.item.countries = topWithOther(acc.maps.countries)
    acc.item.referrers = topWithOther(acc.maps.referrers)
    acc.item.devices = topWithOther(acc.maps.devices)
    return [acc.item]
  })
}
