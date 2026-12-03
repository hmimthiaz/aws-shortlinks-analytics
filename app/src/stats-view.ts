import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, formatDate, formatDateTime, statsQuery } from './format.js'
import { icon, type IconName } from './ui/icons.js'
import { pageHeader, statTiles } from './ui/page.js'
import { emptyState } from './ui/rows.js'
import type { ViewContext } from './view.js'

type Counts = [string, number][]
interface Day {
  date: string
  clicks: number
  bots: number
}

interface Range {
  from: string
  to: string
}

interface StatsBody {
  from: string
  to: string
  days: Day[]
  totals: {
    clicks: number
    bots: number
    countries: Counts
    referrers: Counts
    devices: Counts
  }
  updatedAt?: string
  runTimes: string[]
}

export function joinTimes(times: string[]): string {
  if (times.length < 2) return times.join('')
  return `${times.slice(0, -1).join(', ')} and ${times[times.length - 1]}`
}

function timesADay(runTimes: string[]): string {
  return `${runTimes.length} ${runTimes.length === 1 ? 'time' : 'times'} a day`
}

export function updateLine(
  runTimes: string[],
  updatedAt: string | undefined,
  timeZone: string,
): string {
  const parts = [`Updated ${timesADay(runTimes)}`]
  if (updatedAt) parts.push(`last update ${formatDateTime(updatedAt, timeZone)}`)
  parts.push(`Days are in ${timeZone}`)
  return parts.join(' · ')
}

export function howCounted(runTimes: string[], timeZone: string): [string, string][] {
  return [
    [
      'Clicks',
      'Every time someone opens the short link and is sent on to the destination. Each visit counts, so one person opening it three times is 3 clicks. We don’t store IP addresses, so there are no unique visitors.',
    ],
    [
      'Bot hits',
      'Visits from link previews (WhatsApp, Slack, Facebook, Pinterest…), search engine crawlers, scripts and automated browsers, and requests with no browser name. Counted separately, never as clicks.',
    ],
    [
      'Countries',
      'Where the visit came from, as estimated by our CDN from the network address. It can be wrong for VPNs and mobile networks.',
    ],
    [
      'Referrers',
      'The website the visitor came from, domain only. Apps like WhatsApp and email, and typed or pasted links, usually send nothing, so they show as “Direct / unknown”.',
    ],
    ['Devices', 'Mobile, tablet, desktop or other, worked out from the browser’s name.'],
    [
      'Top 20',
      'Each day keeps the top 20 countries, referrers and devices; the rest are added up under “Other”.',
    ],
    [
      'Campaign tags',
      'utm_ tags on a short link are passed on to the destination but never logged or counted.',
    ],
    [
      'When it updates',
      `${timesADay(runTimes)}, at ${joinTimes(runTimes)} (${timeZone}). Today’s numbers grow through the day; the ${runTimes[0] ?? ''} run finalises the day before.`,
    ],
    ['Days', `Each day runs midnight to midnight in ${timeZone} time.`],
  ]
}

function todayIn(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

export function presetRange(
  days: number,
  now: Date,
  timeZone: string,
): { from: string; to: string } {
  const to = todayIn(now, timeZone)
  const [year, month, day] = to.split('-').map(Number) as [number, number, number]
  const start = new Date(Date.UTC(year, month - 1, day - (days - 1)))
  return { from: start.toISOString().slice(0, 10), to }
}

export function queryRange(hash: string): Range {
  const params = new URLSearchParams(hash.split('?')[1] ?? '')
  return { from: params.get('from') ?? '', to: params.get('to') ?? '' }
}

const PRESET_DAYS = [7, 30, 90]
// The server answers a range-less request with this many days.
const DEFAULT_PRESET = 30

export function activePreset(
  asked: Range,
  shown: Range,
  now: Date,
  timeZone: string,
): number | undefined {
  if (asked.from === '' && asked.to === '') return DEFAULT_PRESET
  return PRESET_DAYS.find((days) => {
    const preset = presetRange(days, now, timeZone)
    return preset.from === shown.from && preset.to === shown.to
  })
}

const REGIONS = new Intl.DisplayNames(['en'], { type: 'region' })

function countryName(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return code
  return REGIONS.of(code) ?? code
}

export function keyLabel(key: string, kind: 'countries' | 'referrers' | 'devices'): string {
  if (key === 'other') return 'Other'
  if (kind === 'referrers') return key === '' || key === '-' ? 'Direct / unknown' : key
  if (key === '' || key === '-') return 'Unknown'
  if (kind === 'countries') return countryName(key.toUpperCase())
  return key.charAt(0).toUpperCase() + key.slice(1)
}

export function botShare(clicks: number, bots: number): number {
  const total = clicks + bots
  return total === 0 ? 0 : Math.round((bots / total) * 100)
}

export function bestDay(days: Day[]): Day | undefined {
  let best: Day | undefined
  for (const day of days) if (day.clicks > 0 && (!best || day.clicks > best.clicks)) best = day
  return best
}

// A day with nothing counted still gets a thin bar, so every day keeps its slot.
const EMPTY_BAR = '2px'

export function barHeight(count: number, max: number): string {
  return count > 0 && max > 0 ? `${(count / max) * 100}%` : EMPTY_BAR
}

export function barHeights(day: Day, max: number): { bots: number; humans: number } {
  if (max <= 0) return { bots: 0, humans: 0 }
  return { bots: (day.bots / max) * 100, humans: (day.clicks / max) * 100 }
}

function dayLabel(date: string): string {
  return formatDate(`${date}T00:00:00Z`, 'UTC')
}

function barCard(
  title: string,
  iconName: IconName,
  rows: Counts,
  kind: 'countries' | 'referrers' | 'devices',
): HTMLElement {
  const max = Math.max(1, ...rows.map(([, n]) => n))
  const list = h('ul', { class: 'space-y-2' })
  for (const [key, n] of rows) {
    list.append(
      h(
        'li',
        {},
        h(
          'div',
          { class: 'flex justify-between gap-2 text-xs mb-1' },
          h('span', { class: 'truncate' }, keyLabel(key, kind)),
          h('span', { class: 'tabular-nums text-base-content/60' }, n.toLocaleString('en-GB')),
        ),
        h('progress', {
          class: 'progress progress-primary h-1.5',
          value: String(n),
          max: String(max),
        }),
      ),
    )
  }
  return h(
    'div',
    { class: 'card bg-base-100 border border-base-300' },
    h(
      'div',
      { class: 'card-body gap-3' },
      h('h3', { class: 'font-semibold flex items-center gap-2' }, icon(iconName), title),
      list,
    ),
  )
}

function chartCard(days: Day[]): HTMLElement {
  const max = Math.max(1, ...days.map((d) => d.clicks + d.bots))
  const bars = h('div', { class: 'flex items-end gap-px sm:gap-1 h-48 mt-4' })
  for (const day of days) {
    const column = h('div', {
      class: 'flex-1 min-w-0 flex flex-col justify-end h-full',
      title: `${dayLabel(day.date)}: ${day.clicks} clicks, ${day.bots} bots`,
    })
    if (day.clicks + day.bots === 0) {
      const empty = h('div', { class: 'bg-base-300 rounded-sm' })
      empty.style.height = barHeight(0, max)
      column.append(empty)
    } else {
      const heights = barHeights(day, max)
      const bots = h('div', { class: 'bg-base-300 rounded-t-sm' })
      bots.style.height = `${heights.bots}%`
      const humans = h('div', { class: 'bg-primary rounded-b-sm' })
      humans.style.height = `${heights.humans}%`
      column.append(bots, humans)
    }
    bars.append(column)
  }
  const legend = (swatch: string, text: string): HTMLElement =>
    h('span', { class: 'flex items-center gap-1' }, h('span', { class: swatch }), text)
  const first = days[0]
  const last = days[days.length - 1]
  return h(
    'div',
    { class: 'card bg-base-100 border border-base-300 mb-6 overflow-x-clip' },
    h(
      'div',
      { class: 'card-body' },
      h(
        'div',
        { class: 'flex items-center justify-between' },
        h('h3', { class: 'font-semibold' }, 'Clicks per day'),
        h(
          'div',
          { class: 'flex gap-3 text-xs text-base-content/60' },
          legend('w-2.5 h-2.5 rounded-sm bg-primary inline-block', 'Humans'),
          legend('w-2.5 h-2.5 rounded-sm bg-base-300 inline-block', 'Bots'),
        ),
      ),
      bars,
      h(
        'div',
        { class: 'flex justify-between text-xs text-base-content/50 mt-2' },
        h('span', {}, first ? dayLabel(first.date) : ''),
        h('span', {}, last ? dayLabel(last.date) : ''),
      ),
    ),
  )
}

function howCountedBlock(runTimes: string[], timeZone: string): HTMLDetailsElement {
  const list = h('dl', { class: 'grid md:grid-cols-2 gap-x-8 gap-y-4' })
  for (const [term, text] of howCounted(runTimes, timeZone))
    list.append(
      h('div', {}, h('dt', { class: 'font-medium text-base-content' }, term), h('dd', {}, text)),
    )
  return h(
    'details',
    { id: 'how-counted', class: 'collapse collapse-arrow bg-base-100 border border-base-300 mt-6' },
    h(
      'summary',
      { class: 'collapse-title font-semibold flex items-center gap-2' },
      icon('info'),
      'How these numbers are counted',
    ),
    h('div', { class: 'collapse-content text-base-content/70' }, list),
  ) as HTMLDetailsElement
}

export async function renderStats(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
  const timeZone = ctx.me.settings.timeZone
  const code = ctx.route.name === 'stats' ? ctx.route.code : ''
  const base = `#/links/${encodeURIComponent(code)}/stats`
  const range = queryRange(location.hash)
  clear(root)

  const go = (from: string, to: string): void => {
    location.hash = `${base}${statsQuery(from, to)}`
  }
  const fromInput = h('input', {
    type: 'date',
    class: 'input input-sm flex-1 sm:flex-none sm:w-36',
    'aria-label': 'From',
    value: range.from,
  }) as HTMLInputElement
  const toInput = h('input', {
    type: 'date',
    class: 'input input-sm flex-1 sm:flex-none sm:w-36',
    'aria-label': 'To',
    value: range.to,
  }) as HTMLInputElement
  const rangeError = h('p', { class: 'text-error text-xs w-full', role: 'alert' })
  const custom = h(
    'div',
    { class: 'hidden sm:flex flex-wrap items-center gap-2 w-full sm:w-auto' },
    fromInput,
    h('span', { class: 'text-base-content/50' }, '→'),
    toInput,
    h('button', { class: 'btn btn-sm', type: 'submit' }, icon('calendar-search'), 'Apply'),
    rangeError,
  )
  const presets = h('div', { class: 'join' })
  const presetButtons = new Map<number, HTMLElement>()
  for (const days of PRESET_DAYS) {
    const button = h('button', { type: 'button', class: 'btn btn-sm join-item' }, `${days}d`)
    button.addEventListener('click', () => {
      const r = presetRange(days, new Date(), timeZone)
      go(r.from, r.to)
    })
    presetButtons.set(days, button)
    presets.append(button)
  }
  const customToggle = h(
    'button',
    { type: 'button', class: 'btn btn-sm join-item sm:hidden', 'aria-controls': 'custom-range' },
    'Custom',
  )
  custom.id = 'custom-range'
  customToggle.addEventListener('click', () => custom.classList.toggle('hidden'))
  presets.append(customToggle)
  const form = h(
    'form',
    { class: 'flex flex-wrap items-center gap-2 mb-6', novalidate: '' },
    presets,
    custom,
  )
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    go(fromInput.value, toInput.value)
  })

  const title = h(
    'span',
    {},
    'Stats for ',
    h('span', { class: 'font-mono' }, `${ctx.me.domain}/${code}`),
  )
  const header = pageHeader({
    title,
    back: { href: `#/links/${encodeURIComponent(code)}`, label: `${ctx.me.domain}/${code}` },
  })
  const results = h('div')
  root.append(header, results)

  const res = await api(
    `/api/links/${encodeURIComponent(code)}/stats${statsQuery(range.from, range.to)}`,
  )
  if (res.status === 401) {
    onSignedOut()
    return
  }
  if (res.status === 400 && (res.body as { error?: string }).error === 'invalid_range') {
    rangeError.textContent = errorText(res.body)
    custom.classList.remove('hidden')
    results.append(form)
    return
  }
  if (res.status !== 200) {
    results.append(
      h('div', { role: 'alert', class: 'alert alert-error alert-soft' }, errorText(res.body)),
    )
    return
  }
  const body = res.body as StatsBody
  fromInput.value = body.from
  toInput.value = body.to
  const active = activePreset(range, body, new Date(), timeZone)
  for (const [days, button] of presetButtons)
    button.setAttribute(
      'class',
      days === active ? 'btn btn-sm join-item btn-active' : 'btn btn-sm join-item',
    )
  const details = howCountedBlock(body.runTimes, timeZone)
  const link = h('a', { class: 'link', href: '#how-counted' }, 'How it’s counted')
  link.addEventListener('click', (event) => {
    event.preventDefault()
    details.open = true
    details.scrollIntoView()
  })
  const line = h(
    'p',
    { class: 'text-base-content/60 text-xs sm:text-sm -mt-2 sm:-mt-4 mb-4' },
    `${updateLine(body.runTimes, body.updatedAt, timeZone)} · `,
    link,
  )
  results.append(line, form)

  if (body.totals.clicks + body.totals.bots === 0) {
    results.append(
      h(
        'div',
        { class: 'card bg-base-100 border border-base-300' },
        emptyState(
          'chart-no-axes-column',
          'No clicks in this range',
          `Share the link, or pick a wider date range. Stats update ${timesADay(body.runTimes)}.`,
        ),
      ),
      details,
    )
    return
  }

  const days = [...body.days].sort((a, b) => a.date.localeCompare(b.date))
  const best = bestDay(days)
  const first = days[0]
  const last = days[days.length - 1]
  const rangeText = first && last ? `${dayLabel(first.date)} – ${dayLabel(last.date)}` : ''
  results.append(
    statTiles(
      [
        {
          label: 'Human clicks',
          value: body.totals.clicks.toLocaleString('en-GB'),
          desc: rangeText,
          icon: 'mouse-pointer-click',
        },
        {
          label: 'Bot hits',
          value: body.totals.bots.toLocaleString('en-GB'),
          desc: `${botShare(body.totals.clicks, body.totals.bots)}% of traffic, not counted as clicks`,
          icon: 'bot',
        },
        {
          label: 'Best day',
          value: best ? best.clicks.toLocaleString('en-GB') : '0',
          desc: best ? dayLabel(best.date) : '',
          icon: 'trending-up',
        },
      ],
      'grid grid-cols-3 gap-2 sm:gap-4 mb-6',
    ),
    chartCard(days),
    h(
      'div',
      { class: 'grid md:grid-cols-3 gap-6' },
      barCard('Countries', 'earth', body.totals.countries, 'countries'),
      barCard('Referrers', 'external-link', body.totals.referrers, 'referrers'),
      barCard('Devices', 'smartphone', body.totals.devices, 'devices'),
    ),
    details,
  )
}
