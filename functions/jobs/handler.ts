import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { dynamoBlocklistStore } from '../../src/check/blocklist.js'
import { parseSettings } from '../../src/shared/settings.js'
import { liveDocSend } from '../app/dynamo.js'
import { previewEntry, reenableEntry, sweepEntry, type JobDeps } from './sweep.js'

export type JobInput = { mode: 'preview' | 'sweep' | 'reenable'; entryId: string }

const entryId = z.string().regex(/^[A-Za-z0-9_-]{12}$/)

const jobInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('preview'), entryId }),
  z.strictObject({ mode: z.literal('sweep'), entryId }),
  z.strictObject({ mode: z.literal('reenable'), entryId }),
])

const jobs: Record<
  JobInput['mode'],
  (deps: JobDeps, entryId: string) => Promise<object | undefined>
> = {
  preview: previewEntry,
  sweep: sweepEntry,
  reenable: reenableEntry,
}

export function createJobHandler(deps: JobDeps): (event: unknown) => Promise<unknown> {
  return async (event) => {
    const parsed = jobInput.safeParse(event)
    if (!parsed.success) throw new Error('Invalid job input')
    const { mode, entryId } = parsed.data
    const result = await jobs[mode](deps, entryId)
    console.log('Job finished', { mode, entryId, ...result })
    return result
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

function liveDeps(): JobDeps {
  const send = liveDocSend()
  const tableName = requireEnv('TABLE_NAME')
  const settings = parseSettings(requireEnv('SETTINGS'))
  return {
    tableName,
    send,
    blocklist: dynamoBlocklistStore(tableName, send),
    domain: settings.domain,
    limits: settings.limits,
    now: () => Date.now(),
    sleep: async (ms) => {
      await setTimeout(ms)
    },
  }
}

let live: ((event: unknown) => Promise<unknown>) | undefined

export const handler: (event: unknown) => Promise<unknown> = (event) => {
  live ??= createJobHandler(liveDeps())
  return live(event)
}
