export const STATS_MINUTE = 15
export const FULL_RUN_HOUR = 2
export const SHORT_RUN_HOURS = [8, 14, 20] as const

const hhmm = (hour: number): string =>
  `${String(hour).padStart(2, '0')}:${String(STATS_MINUTE).padStart(2, '0')}`

export const STATS_RUN_TIMES: readonly string[] = [FULL_RUN_HOUR, ...SHORT_RUN_HOURS].map(hhmm)
