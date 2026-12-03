import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, statsQuery } from './format.js'
import type { ViewContext } from './view.js'

type Counts = [string, number][]

interface StatsBody {
  days: { date: string; clicks: number; bots: number }[]
  totals: {
    clicks: number
    bots: number
    countries: Counts
    referrers: Counts
    devices: Counts
  }
}

function countTable(title: string, rows: Counts): HTMLElement {
  return h(
    'div',
    {},
    h('h2', {}, title),
    h(
      'table',
      {},
      h(
        'tbody',
        {},
        ...rows.map(([key, n]) => h('tr', {}, h('td', {}, key), h('td', {}, String(n)))),
      ),
    ),
  )
}

export async function renderStats(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { onSignedOut } = ctx
  const code = ctx.route.name === 'stats' ? ctx.route.code : ''
  clear(root)
  const alert = h('p', { role: 'alert' })
  const results = h('div')
  const from = h('input', { type: 'date', name: 'from' }) as HTMLInputElement
  const to = h('input', { type: 'date', name: 'to' }) as HTMLInputElement
  const show = h('button', { type: 'submit' }, 'Show') as HTMLButtonElement
  const form = h('form', {}, h('label', {}, 'From', from), h('label', {}, 'To', to), show)

  async function load(): Promise<void> {
    clear(alert)
    show.disabled = true
    show.textContent = 'Loading…'
    const res = await api(
      `/api/links/${encodeURIComponent(code)}/stats${statsQuery(from.value, to.value)}`,
    )
    show.disabled = false
    show.textContent = 'Show'
    if (res.status === 401) {
      onSignedOut()
      return
    }
    clear(results)
    if (res.status !== 200) {
      alert.textContent = errorText(res.body)
      return
    }
    const body = res.body as StatsBody
    const days = [...body.days].sort((a, b) => b.date.localeCompare(a.date))
    results.append(
      h('p', {}, `Clicks: ${body.totals.clicks}, bots: ${body.totals.bots}`),
      countTable('Countries', body.totals.countries),
      countTable('Referrers', body.totals.referrers),
      countTable('Devices', body.totals.devices),
      h('h2', {}, 'Per day'),
      h(
        'table',
        {},
        h(
          'thead',
          {},
          h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Clicks'), h('th', {}, 'Bots')),
        ),
        h(
          'tbody',
          {},
          ...days.map((d) =>
            h(
              'tr',
              {},
              h('td', {}, d.date),
              h('td', {}, String(d.clicks)),
              h('td', {}, String(d.bots)),
            ),
          ),
        ),
      ),
    )
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void load()
  })
  root.append(
    h('h1', {}, `Stats for ${code}`),
    h('p', {}, h('a', { href: `#/links/${encodeURIComponent(code)}` }, 'Back to link')),
    alert,
    form,
    results,
  )
  await load()
}
