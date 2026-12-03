import { describe, expect, it } from 'vitest'
import { STATS_RUN_TIMES } from '../src/shared/stats-schedule.js'

describe('STATS_RUN_TIMES', () => {
  it('lists the full run first, then the short runs', () => {
    expect(STATS_RUN_TIMES).toEqual(['02:15', '08:15', '14:15', '20:15'])
  })
})
