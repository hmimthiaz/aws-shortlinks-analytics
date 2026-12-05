import { describe, expect, it } from 'vitest'
import { createRefusalMetrics } from '../functions/mcp/metrics.js'

interface Line {
  _aws: {
    Timestamp: number
    CloudWatchMetrics: {
      Namespace: string
      Dimensions: string[][]
      Metrics: { Name: string; Unit: string }[]
    }[]
  }
  Site: string
  [metric: string]: unknown
}

function parse(line: string | undefined): Line {
  return JSON.parse(line ?? '') as Line
}

function setup() {
  let t = 0
  const lines: string[] = []
  const metrics = createRefusalMetrics(
    'example.com',
    () => t,
    (line) => lines.push(line),
  )
  return {
    metrics,
    lines,
    at: (seconds: number) => {
      t = seconds * 1000
    },
  }
}

describe('refusal metrics', () => {
  it('writes the first refusal at once and then at most once a minute', () => {
    const { metrics, lines, at } = setup()
    at(1)
    metrics.record('token')
    expect(lines).toHaveLength(1)
    at(11)
    metrics.record('token')
    expect(lines).toHaveLength(1)
  })

  it('holds counts for 60 s then writes one EMF line', () => {
    const { metrics, lines, at } = setup()
    at(1)
    metrics.record('busy')
    lines.length = 0
    for (let i = 0; i < 3; i++) metrics.record('token')
    expect(lines).toHaveLength(0)
    at(61)
    metrics.record('limit')
    expect(lines).toHaveLength(1)
    const line = parse(lines[0])
    expect(line.RefusedToken).toBe(3)
    expect(line.RefusedLimit).toBe(1)
    expect(line.Site).toBe('example.com')
    expect(line._aws.Timestamp).toBe(61000)
    expect(line._aws.CloudWatchMetrics[0]?.Namespace).toBe('Shortlinks/Mcp')
    expect(line._aws.CloudWatchMetrics[0]?.Dimensions).toEqual([['Site']])
    expect(line._aws.CloudWatchMetrics[0]?.Metrics).toEqual([
      { Name: 'RefusedToken', Unit: 'Count' },
      { Name: 'RefusedLimit', Unit: 'Count' },
    ])
  })

  it('resets counters after a flush', () => {
    const { metrics, lines, at } = setup()
    at(1)
    metrics.record('token')
    at(61)
    metrics.record('limit')
    at(122)
    metrics.record('busy')
    expect(lines).toHaveLength(3)
    const second = parse(lines[2])
    expect(second.Busy).toBe(1)
    expect(second.RefusedToken).toBeUndefined()
    expect(second.RefusedLimit).toBeUndefined()
  })

  it('writes at most one line for 1,000 calls within 59 s', () => {
    const { metrics, lines, at } = setup()
    for (let i = 0; i < 1000; i++) {
      at(i * 0.059)
      metrics.record('origin')
    }
    expect(lines.length).toBeLessThanOrEqual(1)
  })

  it('maps every kind and carries only _aws, Site and metric names', () => {
    const { metrics, lines, at } = setup()
    metrics.record('origin')
    lines.length = 0
    for (const kind of ['origin', 'token', 'limit', 'busy', 'originSecret'] as const) {
      metrics.record(kind)
    }
    at(60)
    metrics.record('origin')
    const line = parse(lines[0])
    expect(Object.keys(line).sort()).toEqual(
      [
        'Busy',
        'RefusedLimit',
        'RefusedOrigin',
        'RefusedOriginSecret',
        'RefusedToken',
        'Site',
        '_aws',
      ].sort(),
    )
    expect(line.RefusedOrigin).toBe(2)
  })
})
