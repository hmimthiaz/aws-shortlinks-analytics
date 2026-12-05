type RefusalKind = 'origin' | 'token' | 'limit' | 'busy' | 'originSecret'

export interface RefusalMetrics {
  record(kind: RefusalKind): void
}

const FLUSH_INTERVAL_MS = 60_000

const METRIC_NAMES: Record<RefusalKind, string> = {
  origin: 'RefusedOrigin',
  token: 'RefusedToken',
  limit: 'RefusedLimit',
  busy: 'Busy',
  originSecret: 'RefusedOriginSecret',
}

export function createRefusalMetrics(
  domain: string,
  now: () => number,
  write: (line: string) => void = (line) => console.log(line),
): RefusalMetrics {
  let counts = new Map<string, number>()
  let lastFlush = -Infinity

  return {
    record(kind) {
      const name = METRIC_NAMES[kind]
      counts.set(name, (counts.get(name) ?? 0) + 1)
      const at = now()
      if (at - lastFlush < FLUSH_INTERVAL_MS) return
      const names = [...counts.keys()]
      write(
        JSON.stringify({
          _aws: {
            Timestamp: at,
            CloudWatchMetrics: [
              {
                Namespace: 'Shortlinks/Mcp',
                Dimensions: [['Site']],
                Metrics: names.map((n) => ({ Name: n, Unit: 'Count' })),
              },
            ],
          },
          Site: domain,
          ...Object.fromEntries(counts),
        }),
      )
      counts = new Map()
      lastFlush = at
    },
  }
}
