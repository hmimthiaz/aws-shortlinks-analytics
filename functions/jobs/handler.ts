import { setTimeout } from 'node:timers/promises'
import {
  CognitoIdentityProviderClient,
  type ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider'
import { z } from 'zod'
import { dynamoBlocklistStore } from '../../src/check/blocklist.js'
import { createAddressKeyLoader } from '../../src/shared/address-key.js'
import { parseSettings } from '../../src/shared/settings.js'
import { liveDocSend } from '../app/dynamo.js'
import { dynamoInviteStore } from '../app/invite-store.js'
import { dynamoMemberStore } from '../app/member-store.js'
import { runCleanup, type CleanupDeps } from './cleanup.js'
import { createPurger } from './purge.js'
import { previewEntry, reenableEntry, sweepEntry, type JobDeps } from './sweep.js'

type EntryMode = 'preview' | 'sweep' | 'reenable'
export type JobInput = { mode: EntryMode; entryId: string } | { mode: 'cleanup' }

export interface JobContext {
  getRemainingTimeInMillis(): number
}

const entryId = z.string().regex(/^[A-Za-z0-9_-]{12}$/)

const jobInput = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('preview'), entryId }),
  z.strictObject({ mode: z.literal('sweep'), entryId }),
  z.strictObject({ mode: z.literal('reenable'), entryId }),
  z.strictObject({ mode: z.literal('cleanup') }),
])

const jobs: Record<EntryMode, (deps: JobDeps, entryId: string) => Promise<object | undefined>> = {
  preview: previewEntry,
  sweep: sweepEntry,
  reenable: reenableEntry,
}

export function createJobHandler(
  deps: JobDeps,
  cleanup?: CleanupDeps,
): (event: unknown, context?: JobContext) => Promise<unknown> {
  return async (event, context) => {
    const parsed = jobInput.safeParse(event)
    if (!parsed.success) throw new Error('Invalid job input')
    const input = parsed.data
    if (input.mode === 'cleanup') {
      if (!cleanup || !context) throw new Error('Cleanup is not configured')
      const result = await runCleanup(cleanup, deps.now(), () => context.getRemainingTimeInMillis())
      console.log('Job finished', { mode: input.mode, ...result })
      return result
    }
    const result = await jobs[input.mode](deps, input.entryId)
    console.log('Job finished', { mode: input.mode, entryId: input.entryId, ...result })
    return result
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

function liveDeps(): { jobDeps: JobDeps; cleanup: CleanupDeps } {
  const send = liveDocSend()
  const tableName = requireEnv('TABLE_NAME')
  const settings = parseSettings(requireEnv('SETTINGS'))
  const jobDeps: JobDeps = {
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
  const cognito = new CognitoIdentityProviderClient({ maxAttempts: 3 })
  const cognitoSend: CleanupDeps['cognitoSend'] = (command) =>
    cognito.send(command as ListUsersCommand)
  const userPoolId = requireEnv('USER_POOL_ID')
  const cleanup: CleanupDeps = {
    tableName,
    userPoolId,
    adminGoogleSub: requireEnv('ADMIN_GOOGLE_SUB'),
    limits: settings.limits,
    cognitoSend,
    send,
    loadAddressKey: createAddressKeyLoader(requireEnv('ADDRESS_KEY_SECRET')),
    invites: dynamoInviteStore(tableName, send, settings),
    members: dynamoMemberStore(tableName, send),
    sweep: (id) => sweepEntry(jobDeps, id),
    purger: createPurger({
      table: tableName,
      statsTable: requireEnv('STATS_TABLE_NAME'),
      send,
      cognitoSend,
      userPoolId,
      settings,
    }),
  }
  return { jobDeps, cleanup }
}

let live: ((event: unknown, context?: JobContext) => Promise<unknown>) | undefined

export const handler = (event: unknown, context: JobContext): Promise<unknown> => {
  if (!live) {
    const { jobDeps, cleanup } = liveDeps()
    live = createJobHandler(jobDeps, cleanup)
  }
  return live(event, context)
}
