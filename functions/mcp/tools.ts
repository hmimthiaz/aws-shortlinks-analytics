import { z } from 'zod'
import type { ActionResult, LinkActions, LinkActor } from '../app/link-actions.js'
import type { LinkView } from '../app/link-store.js'
import { LINK_FILTERS } from '../app/link-store.js'
import { isValidCode, normalizeCode } from '../../src/shared/link-code.js'
import { QR_SVG_SIZE, qrMatrix, qrSvgText, qrUrl } from '../../src/shared/qr.js'
import { addDays, localDate } from '../../src/shared/time.js'
import type { McpActor } from './actor.js'
import type { ToolResult, ToolSet } from './rpc.js'

export interface ToolDeps {
  actions: LinkActions
  domain: string
  timeZone: string
  now: () => number
}

export const STATS_TOOL = 'link_stats'

const LIST_PAGE_SIZE = 25
const RANKED_ENTRIES = 5
const STATS_DAYS = 7
const NOT_FOUND = 'No link with that code.'

const MESSAGES: Record<string, string> = {
  not_found: NOT_FOUND,
  invalid_cursor: 'The list changed. Start again without a cursor.',
  invalid_request: 'Check the arguments.',
  invalid_range: 'That date range is not valid.',
  conflict: 'The link changed meanwhile. Try again.',
  link_not_deleted: 'This link is not deleted.',
  code_taken: 'That code is taken (codes are never reused).',
  code_generation_failed: 'Could not create a code. Try again.',
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false }
const CREATE_HINTS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
}
const UPDATE_HINTS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
}
const DELETE_HINTS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
}
const RESTORE_HINTS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

const codeProperty = { type: 'string', description: 'The short link code.' }
const destinationProperty = {
  type: 'string',
  maxLength: 4096,
  description: 'The full http or https address the short link sends people to.',
}
const codeOnlySchema = {
  type: 'object',
  properties: { code: codeProperty },
  required: ['code'],
  additionalProperties: false,
}

const listArgs = z.strictObject({
  status: z.enum(LINK_FILTERS).optional(),
  query: z.string().optional(),
  deleted: z.boolean().optional(),
  cursor: z.string().optional(),
})
const codeArgs = z.strictObject({ code: z.string() })
const createArgs = z.strictObject({
  destination: z.string().max(4096),
  code: z.string().max(100).optional(),
})
const updateArgs = z
  .strictObject({
    code: z.string(),
    destination: z.string().max(4096).optional(),
    disabled: z.boolean().optional(),
  })
  .refine((value) => value.destination !== undefined || value.disabled !== undefined)

export interface ToolDefinition {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: Record<string, unknown>
}

type ToolRun = (args: Record<string, unknown>) => Promise<ToolResult>

const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: 'create_link',
    title: 'Create a link',
    description:
      'Creates a new short link to the destination, under your account, with a random or chosen code. The destination is checked for safety first. Daily limits apply.',
    inputSchema: {
      type: 'object',
      properties: {
        destination: destinationProperty,
        code: {
          type: 'string',
          description:
            'Optional custom code (3-50 letters, digits, single - or _). Random if left out.',
        },
      },
      required: ['destination'],
      additionalProperties: false,
    },
    annotations: { ...CREATE_HINTS, title: 'Create a link' },
  },
  {
    name: 'list_links',
    title: 'List links',
    description:
      'Lists your short links, newest first, 25 per page. Pass cursor for the next page.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [...LINK_FILTERS],
          description: 'Only links in this state.',
        },
        query: {
          type: 'string',
          description: 'Only links whose code or destination contains this text.',
        },
        deleted: { type: 'boolean', description: 'List deleted links instead.' },
        cursor: { type: 'string', description: 'The nextCursor of the previous page.' },
      },
      additionalProperties: false,
    },
    annotations: { ...READ_ONLY, title: 'List links' },
  },
  {
    name: 'get_link',
    title: 'Get a link',
    description: 'Returns one of your short links by code.',
    inputSchema: {
      type: 'object',
      properties: { code: codeProperty },
      required: ['code'],
      additionalProperties: false,
    },
    annotations: { ...READ_ONLY, title: 'Get a link' },
  },
  {
    name: 'update_link',
    title: 'Change a link',
    description:
      'Changes the destination of one of your links, or pauses (disabled true) or resumes (disabled false) it. A new destination is checked for safety first and can be changed again only after a waiting period.',
    inputSchema: {
      type: 'object',
      properties: {
        code: codeProperty,
        destination: destinationProperty,
        disabled: { type: 'boolean', description: 'True pauses the link, false resumes it.' },
      },
      required: ['code'],
      additionalProperties: false,
    },
    annotations: { ...UPDATE_HINTS, title: 'Change a link' },
  },
  {
    name: 'delete_link',
    title: 'Delete a link',
    description:
      'Deletes one of your links. It stops working within about a minute; you can restore it until restoreUntil.',
    inputSchema: codeOnlySchema,
    annotations: { ...DELETE_HINTS, title: 'Delete a link' },
  },
  {
    name: 'restore_link',
    title: 'Restore a link',
    description:
      'Restores one of your deleted links, if its recovery window is still open. A link the site removed (removedBySite) cannot be restored.',
    inputSchema: codeOnlySchema,
    annotations: { ...RESTORE_HINTS, title: 'Restore a link' },
  },
  {
    name: STATS_TOOL,
    title: 'Link statistics',
    description:
      'Returns clicks per day for the last 7 days, with the top countries, referrers and devices.',
    inputSchema: {
      type: 'object',
      properties: { code: codeProperty },
      required: ['code'],
      additionalProperties: false,
    },
    annotations: { ...READ_ONLY, title: 'Link statistics' },
  },
  {
    name: 'get_link_qr',
    title: 'Link QR code',
    description:
      'Returns the QR code of one of your links as an SVG file the app can save or preview.',
    inputSchema: {
      type: 'object',
      properties: { code: codeProperty },
      required: ['code'],
      additionalProperties: false,
    },
    annotations: { ...READ_ONLY, title: 'Link QR code' },
  },
]

export function toolDefinitions(): readonly ToolDefinition[] {
  return TOOL_DEFINITIONS
}

const success = (data: Record<string, unknown>): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data) }],
  structuredContent: data,
})

const failure = (message: string): ToolResult => ({
  content: [{ type: 'text', text: message }],
  isError: true,
})

function actionFailure(body: Record<string, unknown>): ToolResult {
  const error = typeof body.error === 'string' ? body.error : ''
  const message = typeof body.message === 'string' ? body.message : undefined
  return failure(message ?? MESSAGES[error] ?? 'That did not work.')
}

function argumentsFailure(error: z.ZodError): ToolResult {
  const issue = error.issues[0]
  const names = issue?.code === 'unrecognized_keys' ? issue.keys.join(', ') : issue?.path.join('.')
  return failure(names ? `Check the arguments: ${names}.` : 'Check the arguments.')
}

export function createTools(deps: ToolDeps, actor: McpActor): ToolSet {
  const { actions, domain } = deps
  const linkActor: LinkActor = actor

  function linkOutput(link: LinkView): Record<string, unknown> {
    return {
      code: link.code,
      shortUrl: qrUrl(domain, link.code),
      destination: link.destination,
      status: link.status,
      paused: link.ownerDisabled !== undefined,
      heldForSafety: link.safetyDisabled !== undefined,
      disabledBySite: link.adminDisabled !== undefined,
      createdAt: link.createdAt,
      ...(link.updatedAt === undefined ? {} : { updatedAt: link.updatedAt }),
      ...(link.lastCheckedAt === undefined ? {} : { lastCheckedAt: link.lastCheckedAt }),
      ...(link.clicks === undefined ? {} : { clicks: link.clicks }),
      ...(link.deletedAt === undefined ? {} : { deletedAt: link.deletedAt }),
      ...(link.deletedBy === 'admin' ? { removedBySite: true } : {}),
      ...(link.restoreUntil === undefined || link.deletedBy === 'admin'
        ? {}
        : { restoreUntil: link.restoreUntil }),
    }
  }

  // Ownership is decided by the shared actions, exactly as in the app.
  async function storedLink(raw: string): Promise<LinkView | undefined> {
    const code = normalizeCode(raw)
    if (!isValidCode(code)) return undefined
    return actions.visibleLink(code, linkActor)
  }

  async function ownLink(raw: string): Promise<LinkView | undefined> {
    const link = await storedLink(raw)
    return link && actions.present(link)
  }

  // Runs one of the app's write actions on a link the actor may see.
  async function writeLink(
    raw: string,
    write: (link: LinkView) => Promise<ActionResult>,
  ): Promise<ToolResult> {
    const link = await storedLink(raw)
    if (!link) return failure(NOT_FOUND)
    const result = await write(link)
    if (result.status !== 200) return actionFailure(result.body)
    return success({ link: linkOutput(result.body.link as LinkView) })
  }

  const runs = new Map<string, ToolRun>([
    [
      'create_link',
      async (args) => {
        const parsed = createArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const { destination, code } = parsed.data
        const result = await actions.create(
          linkActor,
          code === undefined || code === '' ? { destination } : { destination, code },
        )
        if (result.status !== 201) return actionFailure(result.body)
        return success({ link: linkOutput(result.body.link as LinkView) })
      },
    ],
    [
      'list_links',
      async (args) => {
        const parsed = listArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const { status, query, deleted, cursor } = parsed.data
        const result = await actions.listOwn(
          linkActor,
          { status, q: query, deleted: deleted ? '1' : undefined, cursor },
          { limit: LIST_PAGE_SIZE, withCounts: false },
        )
        if (result.status !== 200) return actionFailure(result.body)
        const items = (result.body.items as LinkView[]).map(linkOutput)
        return success({ items, nextCursor: result.body.nextCursor ?? null })
      },
    ],
    [
      'get_link',
      async (args) => {
        const parsed = codeArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const link = await ownLink(parsed.data.code)
        return link ? success({ link: linkOutput(link) }) : failure(NOT_FOUND)
      },
    ],
    [
      'update_link',
      async (args) => {
        const parsed = updateArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const { code, destination, disabled } = parsed.data
        const change = {
          ...(destination === undefined ? {} : { destination }),
          ...(disabled === undefined ? {} : { disabled }),
        }
        return writeLink(code, (link) => actions.patch(link.code, link, linkActor, change))
      },
    ],
    [
      'delete_link',
      async (args) => {
        const parsed = codeArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const link = await storedLink(parsed.data.code)
        if (!link) return failure(NOT_FOUND)
        const result = await actions.softDelete(link.code, link, linkActor)
        if (result.status !== 200) return actionFailure(result.body)
        const deleted = result.body.link as LinkView
        return success({ code: deleted.code, deleted: true, restoreUntil: deleted.restoreUntil })
      },
    ],
    [
      'restore_link',
      async (args) => {
        const parsed = codeArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        return writeLink(parsed.data.code, (link) => actions.restore(link.code, link, linkActor))
      },
    ],
    [
      STATS_TOOL,
      async (args) => {
        const parsed = codeArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const link = await ownLink(parsed.data.code)
        if (!link) return failure(NOT_FOUND)
        const to = localDate(deps.now(), deps.timeZone)
        const from = addDays(to, -(STATS_DAYS - 1))
        const result = await actions.stats(link.code, { from, to })
        if (result.status !== 200) return actionFailure(result.body)
        const summary = result.body as unknown as {
          days: { date: string; clicks: number; bots: number }[]
          totals: {
            clicks: number
            bots: number
            countries: [string, number][]
            referrers: [string, number][]
            devices: [string, number][]
          }
        }
        const { totals } = summary
        return success({
          code: link.code,
          from,
          to,
          days: summary.days,
          totals: { clicks: totals.clicks, bots: totals.bots },
          countries: totals.countries.slice(0, RANKED_ENTRIES),
          referrers: totals.referrers.slice(0, RANKED_ENTRIES),
          devices: totals.devices.slice(0, RANKED_ENTRIES),
        })
      },
    ],
    [
      'get_link_qr',
      async (args) => {
        const parsed = codeArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const link = await ownLink(parsed.data.code)
        if (!link) return failure(NOT_FOUND)
        const svg = qrSvgText(qrMatrix(qrUrl(domain, link.code)), QR_SVG_SIZE)
        return { content: [{ type: 'text', text: svg }] }
      },
    ],
  ])

  return {
    list: () => [...toolDefinitions()],
    async call(name, args) {
      return runs.get(name)?.(args)
    },
  }
}
