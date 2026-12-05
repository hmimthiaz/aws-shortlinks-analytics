import { z } from 'zod'
import type { LinkActions, LinkActor } from '../app/link-actions.js'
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
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false }

const codeProperty = { type: 'string', description: 'The short link code.' }

const listArgs = z.strictObject({
  status: z.enum(LINK_FILTERS).optional(),
  query: z.string().optional(),
  deleted: z.boolean().optional(),
  cursor: z.string().optional(),
})
const codeArgs = z.strictObject({ code: z.string() })

interface Tool {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: Record<string, unknown>
  run(args: Record<string, unknown>): Promise<ToolResult>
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
  const path = error.issues[0]?.path.join('.') ?? ''
  return failure(`Check the arguments: ${path}.`)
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
      ...(link.restoreUntil === undefined ? {} : { restoreUntil: link.restoreUntil }),
    }
  }

  // Ownership is decided by the shared actions, exactly as in the app.
  async function ownLink(raw: string): Promise<LinkView | undefined> {
    const code = normalizeCode(raw)
    if (!isValidCode(code)) return undefined
    const link = await actions.visibleLink(code, linkActor)
    return link && actions.present(link)
  }

  const tools: Tool[] = [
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
      async run(args) {
        const parsed = listArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const { status, query, deleted, cursor } = parsed.data
        const result = await actions.listOwn(
          linkActor,
          { status, q: query, deleted: deleted ? '1' : undefined, cursor },
          LIST_PAGE_SIZE,
        )
        if (result.status !== 200) return actionFailure(result.body)
        const items = (result.body.items as LinkView[]).map(linkOutput)
        return success({ items, nextCursor: result.body.nextCursor ?? null })
      },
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
      async run(args) {
        const parsed = codeArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const link = await ownLink(parsed.data.code)
        return link ? success({ link: linkOutput(link) }) : failure(NOT_FOUND)
      },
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
      async run(args) {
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
      async run(args) {
        const parsed = codeArgs.safeParse(args)
        if (!parsed.success) return argumentsFailure(parsed.error)
        const link = await ownLink(parsed.data.code)
        if (!link) return failure(NOT_FOUND)
        const svg = qrSvgText(qrMatrix(qrUrl(domain, link.code)), QR_SVG_SIZE)
        return { content: [{ type: 'text', text: svg }] }
      },
    },
  ]

  return {
    list: () =>
      tools.map(({ name, title, description, inputSchema, annotations }) => ({
        name,
        title,
        description,
        inputSchema,
        annotations,
      })),
    async call(name, args) {
      return tools.find((tool) => tool.name === name)?.run(args)
    },
  }
}
