import { api } from './api.js'
import { clear, h } from './dom.js'
import { errorText, formatDate, formatDateTime, statsQuery } from './format.js'
import { barHeight, presetRange } from './stats-view.js'
import { linkBadge } from './ui/badges.js'
import { busy } from './ui/busy.js'
import { confirmDialog } from './ui/confirm.js'
import { applyServerError, checkAll, field, formAlert, type Field } from './ui/field.js'
import { icon, type IconName } from './ui/icons.js'
import { pageHeader } from './ui/page.js'
import { openQrDialog } from './ui/qr.js'
import { emptyCard } from './ui/rows.js'
import { codeError, destinationError } from './ui/rules.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

interface LinkView {
  code: string
  status: string
  createdAt: string
  clicks?: number
  destination?: string
  safetyDisabled?: {
    source: 'blocklist' | 'webrisk' | 'admin-check'
    notice: string
    at: string
    entryId?: string
  }
  adminDisabled?: boolean
  ownerDisabled?: boolean
  deletedAt?: string
  deletedBy?: 'admin'
  restoreUntil?: string
  lastCheckedAt?: string
  redirectChain?: string[]
}

function linkOf(body: unknown): LinkView {
  return (body as { link: LinkView }).link
}

function wrapControl(f: Field, wrapper: HTMLElement): void {
  f.root.replaceChild(wrapper, f.control)
  wrapper.append(f.control)
}

function nextCard(ctx: ViewContext): HTMLElement {
  const { maxRedirectHops, recheckIntervalDays } = memberSettings(ctx.me)
  const item = (name: IconName, text: string): HTMLElement =>
    h('li', { class: 'flex gap-2' }, icon(name, 'mt-0.5'), h('span', {}, text))
  return h(
    'div',
    { class: 'card bg-base-100 border border-base-300' },
    h(
      'div',
      { class: 'card-body gap-3' },
      h(
        'h3',
        { class: 'font-semibold flex items-center gap-2' },
        icon('shield-check'),
        'What happens next',
      ),
      h(
        'ul',
        { class: 'space-y-3 text-base-content/70' },
        item(
          'scan-search',
          `We check the destination with Google Web Risk and follow its redirects (up to ${maxRedirectHops}).`,
        ),
        item('zap', 'The link works within seconds of being created.'),
        item(
          'refresh-cw',
          `Destinations are re-checked every ${recheckIntervalDays} days. Unsafe ones are paused automatically.`,
        ),
      ),
    ),
  )
}

function quotaCard(ctx: ViewContext): HTMLElement {
  const used = ctx.me.linksToday ?? 0
  const limit = memberSettings(ctx.me).linksPerUserPerDay
  return h(
    'div',
    { class: 'card bg-base-100 border border-base-300' },
    h(
      'div',
      { class: 'card-body gap-2' },
      h(
        'div',
        { class: 'flex justify-between text-xs' },
        h('span', { class: 'text-base-content/60' }, 'Links created today'),
        h('span', { class: 'font-medium' }, `${used} of ${limit}`),
      ),
      h('progress', { class: 'progress w-full', value: String(used), max: String(limit) }),
      h(
        'p',
        { class: 'text-xs text-base-content/50' },
        `The daily limit resets at midnight, ${memberSettings(ctx.me).timeZone} time.`,
      ),
    ),
  )
}

export function renderNewLink(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  clear(root)

  const destInput = h('input', {
    type: 'url',
    placeholder: 'https://example.com/a/very/long/page',
    autocomplete: 'off',
  }) as HTMLInputElement
  const destination = field({
    id: 'dest',
    label: 'Destination',
    help: 'The full address people land on, starting with https://',
    control: destInput,
    validate: (v) => destinationError(v, me.domain),
  })
  wrapControl(destination, h('label', { class: 'input w-full' }, icon('globe', 'opacity-50')))

  const codeInput = h('input', {
    class: 'mono',
    placeholder: 'my-event',
    autocomplete: 'off',
  }) as HTMLInputElement
  const code = field({
    id: 'code',
    label: 'Custom code',
    optional: true,
    help: 'Leave blank for a random 7-character code. 3–50 lowercase letters or digits; - or _ between them.',
    control: codeInput,
    validate: codeError,
  })
  wrapControl(
    code,
    h(
      'label',
      { class: 'input w-full' },
      h('span', { class: 'text-base-content/50 mono' }, `${me.domain}/`),
    ),
  )

  const previewCode = h('span', { class: 'text-base-content/40' }, 'a random code')
  const preview = h('div', { class: 'mono font-medium text-base' }, `${me.domain}/`, previewCode)
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toLowerCase()
    previewCode.textContent = codeInput.value || 'a random code'
    previewCode.setAttribute('class', codeInput.value ? '' : 'text-base-content/40')
  })

  const alert = formAlert()
  const fields = me.isAdmin ? [destination, code] : [destination]
  const submit = h(
    'button',
    { type: 'submit', class: 'btn btn-primary btn-sm' },
    icon('sparkles'),
    'Create link',
  ) as HTMLButtonElement

  const form = h(
    'form',
    { class: 'card bg-base-100 border border-base-300 lg:col-span-2 min-w-0', novalidate: '' },
    h(
      'div',
      { class: 'card-body gap-2' },
      destination.root,
      ...(me.isAdmin ? [code.root] : []),
      h(
        'div',
        { class: 'bg-base-200 rounded-box p-4 mt-2' },
        h('div', { class: 'text-xs text-base-content/60 mb-1' }, 'Your short link'),
        preview,
      ),
      alert.el,
      h(
        'div',
        { class: 'card-actions justify-end mt-2' },
        h('a', { href: '#/', class: 'btn btn-ghost btn-sm' }, 'Cancel'),
        submit,
      ),
    ),
  )

  function showAlert(res: { status: number; body: unknown }): void {
    const body = res.body as { error?: string; message?: string }
    alert.show(errorText(res.body))
    if (body.error !== 'link_refused') return
    alert.el.replaceChildren(
      icon('shield-alert'),
      h(
        'div',
        {},
        h('div', { class: 'font-medium' }, 'We can’t shorten this address'),
        h('div', { class: 'text-xs' }, errorText(res.body)),
      ),
    )
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    alert.clear()
    if (!checkAll(fields)) return
    void (async () => {
      const restore = busy(submit, 'Checking destination…')
      const payload: { destination: string; code?: string } = { destination: destInput.value }
      if (me.isAdmin && codeInput.value) payload.code = codeInput.value
      const res = await api('/api/links', { method: 'POST', body: payload })
      restore()
      if (res.status === 401) {
        onSignedOut()
        return
      }
      if (res.status === 201) {
        if (root.isConnected) {
          toast('Link created', 'success')
          location.hash = `#/links/${encodeURIComponent(linkOf(res.body).code)}`
        }
        return
      }
      const mapped = applyServerError(res.body, {
        invalid_destination: { field: destination },
        invalid_code: { field: code },
        code_taken: {
          field: code,
          text: 'That code is taken. Codes are never reused, even after deletion.',
        },
      })
      if (mapped) {
        const target =
          (res.body as { error: string }).error === 'invalid_destination' ? destination : code
        target.control.focus()
        return
      }
      showAlert(res)
    })()
  })

  root.append(
    pageHeader({
      title: 'New link',
      description: 'Paste a long address and get a short one to share.',
      back: { href: '#/', label: 'My links' },
    }),
    h(
      'div',
      { class: 'grid lg:grid-cols-3 gap-6' },
      form,
      h(
        'div',
        { class: 'space-y-4 min-w-0' },
        nextCard(ctx),
        ...(me.isAdmin ? [] : [quotaCard(ctx)]),
      ),
    ),
  )
  return Promise.resolve()
}

type LinkNotice = 'deleted' | 'hold-blocklist' | 'hold' | 'admin' | 'removed' | 'paused' | 'none'

export function linkNotice(
  link: Pick<
    LinkView,
    'status' | 'deletedAt' | 'safetyDisabled' | 'adminDisabled' | 'ownerDisabled'
  >,
): LinkNotice {
  if (link.deletedAt) return 'deleted'
  if (link.safetyDisabled)
    return link.safetyDisabled.source === 'blocklist' ? 'hold-blocklist' : 'hold'
  if (link.adminDisabled) return 'admin'
  if (link.status === 'removed') return 'removed'
  if (link.ownerDisabled) return 'paused'
  return 'none'
}

// The switch is on while the link is live; its label says the current state.
export function liveSwitchText(paused: boolean): { title: string; text: string } {
  return paused
    ? { title: 'Link is paused', text: 'Switch on to start redirecting visitors again.' }
    : {
        title: 'Link is live',
        text: 'Switch off to pause it: visitors see a “link disabled” page. You can switch it back on any time.',
      }
}

const CARD = 'card bg-base-100 border border-base-300'
const HOLD_SOURCE: Record<string, string> = {
  blocklist: 'A blocklist entry matched this destination',
  webrisk: 'Google Web Risk flagged this destination',
  'admin-check': 'An admin safety check flagged this destination',
}
const REPORT_URL = 'https://www.google.com/safebrowsing/report_error/'

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast('Copied')
  } catch {
    toast("Couldn't copy. Select the text instead.", 'error')
  }
}

function headerButton(iconName: IconName, label: string): HTMLButtonElement {
  return h(
    'button',
    { type: 'button', class: 'btn btn-sm', 'aria-label': label },
    icon(iconName),
    h('span', { class: 'hidden sm:inline' }, label),
  ) as HTMLButtonElement
}

function noticeBox(
  cls: string,
  iconName: IconName,
  title: string,
  text: (Node | string)[],
  extra: Node[] = [],
): HTMLElement {
  return h(
    'div',
    { role: 'alert', class: cls },
    icon(iconName),
    h(
      'div',
      {},
      h('div', { class: 'font-medium' }, title),
      h('div', { class: 'text-xs' }, ...text),
      ...extra,
    ),
  )
}

function appealHelp(domain: string): HTMLElement {
  return h(
    'details',
    { class: 'mt-2 text-xs text-base-content' },
    h('summary', { class: 'cursor-pointer font-medium' }, 'Think Google got it wrong?'),
    h(
      'ol',
      { class: 'list-decimal ml-4 mt-2 space-y-1' },
      h(
        'li',
        {},
        h('b', {}, 'If you own the website:'),
        ' open Google Search Console → Security issues → ',
        h('b', {}, 'Request a review'),
        '. Reviews usually take about a day.',
      ),
      h(
        'li',
        {},
        h('b', {}, 'If you don’t own it:'),
        ' report the mistake with ',
        h(
          'a',
          { class: 'link', href: REPORT_URL, target: '_blank', rel: 'noopener noreferrer' },
          'Google’s error report form',
        ),
        '.',
      ),
      h('li', {}, `${domain} can’t remove Google’s flag; only Google can.`),
    ),
  )
}

function card(...children: Node[]): HTMLElement {
  return h('div', { class: CARD }, h('div', { class: 'card-body gap-3' }, ...children))
}

function timeline(chain: string[], held: boolean): HTMLElement {
  const tone = held ? 'timeline-middle text-error' : 'timeline-middle text-success'
  return h(
    'ul',
    { class: 'timeline timeline-vertical timeline-compact' },
    ...chain.map((url, i) => {
      const last = i === chain.length - 1
      const item = h('li', {})
      if (i > 0) item.append(h('hr', {}))
      item.append(
        h('div', { class: tone }, icon(last ? 'circle-check' : 'circle-dot')),
        h('div', { class: 'timeline-end mono text-xs break-all py-1' }, url),
      )
      if (!last) item.append(h('hr', {}))
      return item
    }),
  )
}

function redirectText(hops: number): string {
  if (hops === 0) return 'doesn’t redirect'
  return `redirects ${hops} ${hops === 1 ? 'time' : 'times'} before landing:`
}

function safetyCard(link: LinkView, timeZone: string): HTMLElement {
  const top = h(
    'div',
    { class: 'flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1' },
    h('h2', { class: 'font-semibold' }, 'Safety check'),
  )
  if (link.lastCheckedAt)
    top.append(
      h(
        'span',
        { class: 'text-xs text-base-content/50 flex items-center gap-1' },
        icon('clock'),
        `Last checked ${formatDateTime(link.lastCheckedAt, timeZone)}`,
      ),
    )
  const chain = link.redirectChain?.length ? link.redirectChain : [link.destination ?? '']
  const hops = chain.length - 1
  const hold = link.safetyDisabled
  const summary = hold
    ? h(
        'div',
        { class: 'flex gap-2 text-error' },
        icon('shield-alert', 'mt-0.5'),
        h(
          'span',
          {},
          `${HOLD_SOURCE[hold.source] ?? hold.notice} on ${formatDate(hold.at, timeZone)}.${hops > 0 ? ` It ${redirectText(hops)}` : ''}`,
        ),
      )
    : h(
        'p',
        { class: 'text-base-content/60' },
        `The destination passed Google Web Risk and ${redirectText(hops)}${hops === 0 ? '.' : ''}`,
      )
  const body = card(top, summary)
  if (hops > 0) body.firstElementChild?.append(timeline(chain, Boolean(hold)))
  return body
}

interface StatsBody {
  days: { date: string; clicks: number; bots: number }[]
  totals: { clicks: number }
}

function drawStats(target: HTMLElement, stats: StatsBody): void {
  const days = stats.days.slice(-7)
  const max = Math.max(1, ...days.map((d) => d.clicks))
  const bars = h('div', { class: 'flex items-end gap-1 h-16' })
  for (const day of days) {
    const bar = h('div', {
      class: day.clicks > 0 ? 'flex-1 bg-primary/80 rounded-sm' : 'flex-1 bg-base-300 rounded-sm',
      title: `${day.date}: ${day.clicks.toLocaleString()} clicks`,
    })
    bar.style.height = barHeight(day.clicks, max)
    bars.append(bar)
  }
  target.setAttribute('class', 'flex flex-col gap-3')
  target.replaceChildren(
    h(
      'div',
      { class: 'text-3xl font-semibold tabular-nums' },
      stats.totals.clicks.toLocaleString(),
    ),
    bars,
  )
}

export async function renderEditLink(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const { timeZone, editCooldownHours, deletedLinkRecoveryDays } = memberSettings(me)
  const code = ctx.route.name === 'edit' ? ctx.route.code : ''
  const shortLink = `${me.domain}/${code}`
  const path = `/api/links/${encodeURIComponent(code)}`
  const statsHref = `#/links/${encodeURIComponent(code)}/stats`
  clear(root)

  const res = await api(path)
  if (res.status === 401) {
    onSignedOut()
    return
  }
  if (res.status !== 200) {
    root.append(
      pageHeader({ title: 'Link not found', back: { href: '#/', label: 'My links' } }),
      res.status === 404
        ? emptyCard('search-x', 'Link not found', 'Check the address, or find it in My links.')
        : emptyCard('cloud-off', 'Couldn’t load this link', errorText(res.body)),
    )
    return
  }
  let link = linkOf(res.body)

  const statsBody = h('div', { class: 'text-base-content/60 text-xs' }, 'Loading…')
  const statsCard = card(
    h('h2', { class: 'font-semibold' }, 'Last 7 days'),
    statsBody,
    h(
      'a',
      { href: statsHref, class: 'link link-hover text-xs inline-flex items-center gap-1' },
      'Full stats',
      icon('arrow-right'),
    ),
  )

  function signedOut(status: number): boolean {
    if (status === 401) onSignedOut()
    return status === 401
  }

  function update(updated: LinkView): void {
    link = updated
    if (root.isConnected) draw()
  }

  function header(): HTMLElement {
    const copy = headerButton('copy', 'Copy')
    copy.addEventListener('click', () => void copyText(`https://${shortLink}`))
    const qr = headerButton('qr-code', 'QR code')
    qr.addEventListener('click', () => openQrDialog(me.domain, code))
    const stats = h(
      'a',
      { href: statsHref, class: 'btn btn-sm', 'aria-label': 'Stats' },
      icon('chart-column'),
      h('span', { class: 'hidden sm:inline' }, 'Stats'),
    )
    const clicks = link.clicks ?? 0
    return pageHeader({
      title: h(
        'span',
        { class: 'flex flex-wrap items-center gap-3' },
        h('span', { class: 'mono break-all' }, shortLink),
        linkBadge(link),
      ),
      description: `Created ${formatDate(link.createdAt, timeZone)} · ${clicks.toLocaleString()} ${clicks === 1 ? 'click' : 'clicks'}`,
      back: { href: '#/', label: 'My links' },
      actions: [copy, qr, stats],
    })
  }

  function clearHoldButton(): HTMLElement {
    const button = h(
      'button',
      { type: 'button', class: 'btn btn-sm' },
      icon('shield-off'),
      'Clear hold',
    )
    button.addEventListener('click', () => {
      const hold = link.safetyDisabled
      const held = hold ? `${hold.notice} (${formatDate(hold.at, timeZone)})` : ''
      confirmDialog({
        title: `Clear the safety hold on ${shortLink}?`,
        body: h(
          'span',
          {},
          h(
            'dl',
            {
              class: 'text-xs grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 my-3 text-base-content',
            },
            h('dt', { class: 'text-base-content/60' }, 'Destination'),
            h('dd', { class: 'mono break-all' }, link.destination ?? ''),
            h('dt', { class: 'text-base-content/60' }, 'Held because'),
            h('dd', {}, held),
          ),
          'The link starts redirecting again within 60 seconds. Only do this if you’ve checked the destination yourself. If Google still lists it, the next weekly check will put the hold back.',
        ),
        confirmLabel: 'Clear hold',
        danger: false,
        onConfirm: async () => {
          const result = await api(path, { method: 'PATCH', body: { clearSafety: true } })
          if (signedOut(result.status)) return undefined
          if (result.status !== 200) return errorText(result.body)
          toast('Safety hold cleared. The link works again within 60 seconds.', 'success')
          update(linkOf(result.body))
          return undefined
        },
      })
    })
    return button
  }

  function notice(kind: LinkNotice): HTMLElement | undefined {
    const hold = link.safetyDisabled
    const visitors = 'Visitors see a warning page instead of the destination.'
    if (kind === 'hold' && hold)
      return noticeBox(
        'alert alert-error alert-soft mb-6',
        'shield-alert',
        'Paused for safety',
        [`${hold.notice} ${visitors}`],
        [appealHelp(me.domain), ...(me.isAdmin ? [clearHoldButton()] : [])],
      )
    if (kind === 'hold-blocklist' && hold)
      return noticeBox('alert alert-error alert-soft mb-6', 'shield-alert', 'Paused for safety', [
        `${hold.notice} ${visitors}`,
        ...(me.isAdmin
          ? [
              ' A blocklist entry matches this destination. Remove the entry or re-enable its links from the ',
              h('a', { class: 'link', href: '#/blocklist' }, 'Blocklist'),
              '.',
            ]
          : []),
      ])
    if (kind === 'admin')
      return noticeBox(
        'alert alert-warning alert-soft mb-6',
        'lock',
        'Disabled by the admin',
        me.contactForm
          ? [
              'You can’t edit or re-enable this link. If you think this is a mistake, use ',
              h('a', { class: 'link', href: `https://${me.domain}/contact` }, 'the contact form'),
              '.',
            ]
          : [
              'You can’t edit or re-enable this link. Contact ',
              h('a', { class: 'link', href: `mailto:${me.contactEmail}` }, me.contactEmail),
              ' if you think this is a mistake.',
            ],
      )
    if (kind === 'removed')
      return noticeBox('alert alert-soft mb-6', 'ban', 'Removed', [
        'This link was removed and can’t be edited. Its stats are still available.',
      ])
    if (kind === 'paused')
      return noticeBox('alert alert-soft mb-6', 'pause', 'Paused', [
        'Visitors see a “link disabled” page. Resume it whenever you like.',
      ])
    return undefined
  }

  function destinationCard(readOnly: boolean): HTMLElement {
    const input = h('input', {
      type: 'url',
      autocomplete: 'off',
    }) as HTMLInputElement
    input.value = link.destination ?? ''
    input.disabled = readOnly
    const dest = field({
      id: 'dest',
      label: 'Where this link goes',
      help: `You can change the destination once every ${editCooldownHours} hours. Changes reach visitors within 60 seconds.`,
      control: input,
      validate: (v) => destinationError(v, me.domain),
    })
    wrapControl(dest, h('label', { class: 'input w-full' }, icon('globe', 'opacity-50')))
    const alert = formAlert()
    const body = h(
      'div',
      { class: 'card-body gap-2' },
      h('h2', { class: 'font-semibold' }, 'Destination'),
      dest.root,
      alert.el,
    )
    const form = h('form', { class: CARD, novalidate: '' }, body)
    if (readOnly) return form
    const save = h(
      'button',
      { type: 'submit', class: 'btn btn-primary btn-sm' },
      icon('save'),
      'Save destination',
    ) as HTMLButtonElement
    body.append(h('div', { class: 'card-actions justify-end' }, save))
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      alert.clear()
      if (!checkAll([dest])) return
      void (async () => {
        const restore = busy(save, 'Checking destination…')
        const result = await api(path, { method: 'PATCH', body: { destination: input.value } })
        restore()
        if (signedOut(result.status)) return
        if (result.status === 200) {
          toast('Destination saved', 'success')
          update(linkOf(result.body))
          return
        }
        if (applyServerError(result.body, { invalid_destination: { field: dest } })) {
          input.focus()
          return
        }
        const error = (result.body as { error?: string } | null)?.error
        alert.show(
          error === 'conflict'
            ? 'This link changed meanwhile. Reload the page.'
            : errorText(result.body),
        )
      })()
    })
    return form
  }

  function manageCard(): HTMLElement {
    const paused = Boolean(link.ownerDisabled)
    const locked = Boolean(link.safetyDisabled || link.adminDisabled)
    const liveSwitch = liveSwitchText(paused)
    const toggle = h('input', {
      type: 'checkbox',
      class: 'toggle toggle-sm toggle-success',
      'aria-label': 'Link is live',
    }) as HTMLInputElement
    toggle.checked = !paused
    toggle.disabled = locked
    toggle.addEventListener('change', () => {
      void (async () => {
        toggle.disabled = true
        const result = await api(path, { method: 'PATCH', body: { disabled: !toggle.checked } })
        if (signedOut(result.status)) return
        if (result.status !== 200) {
          toggle.checked = !paused
          toggle.disabled = false
          toast(errorText(result.body), 'error')
          return
        }
        toast(paused ? 'Link resumed' : 'Link paused', 'success')
        update(linkOf(result.body))
      })()
    })
    const remove = h(
      'button',
      { type: 'button', class: 'btn btn-sm btn-error btn-outline' },
      icon('trash-2'),
      'Delete',
    )
    remove.addEventListener('click', () => {
      confirmDialog({
        title: `Delete ${shortLink}?`,
        body: `The link stops working immediately. You can restore it from Deleted for ${deletedLinkRecoveryDays} days; after that the code is gone for good.`,
        confirmLabel: 'Delete link',
        onConfirm: async () => {
          const result = await api(path, { method: 'DELETE' })
          if (signedOut(result.status)) return undefined
          if (result.status !== 200) return errorText(result.body)
          toast('Link deleted', 'success')
          update(linkOf(result.body))
          return undefined
        },
      })
    })
    return h(
      'div',
      { class: 'card bg-base-100 border border-error/30' },
      h(
        'div',
        { class: 'card-body gap-4' },
        h('h2', { class: 'font-semibold' }, 'Manage'),
        h(
          'div',
          { class: 'flex items-start justify-between gap-4' },
          h(
            'div',
            {},
            h('div', { class: 'font-medium' }, liveSwitch.title),
            h('div', { class: 'text-xs text-base-content/60' }, liveSwitch.text),
          ),
          toggle,
        ),
        h('div', { class: 'divider my-0' }),
        h(
          'div',
          { class: 'flex items-start justify-between gap-4' },
          h(
            'div',
            {},
            h('div', { class: 'font-medium text-error' }, 'Delete link'),
            h(
              'div',
              { class: 'text-xs text-base-content/60' },
              `Stops working now. Restorable for ${deletedLinkRecoveryDays} days.`,
            ),
          ),
          remove,
        ),
      ),
    )
  }

  function deletedCard(): HTMLElement {
    const stopped = `It stopped working on ${formatDate(link.deletedAt ?? '', timeZone)}.`
    if (link.deletedBy === 'admin' && !me.isAdmin) {
      return emptyCard(
        'trash-2',
        'This link was removed',
        `${stopped} An admin removed it, so it cannot be restored.`,
      )
    }
    const restore = h(
      'button',
      { type: 'button', class: 'btn btn-primary btn-sm' },
      icon('undo-2'),
      'Restore link',
    ) as HTMLButtonElement
    restore.addEventListener('click', () => {
      void (async () => {
        const done = busy(restore, 'Restoring…')
        const result = await api(`${path}/restore`, { method: 'POST' })
        done()
        if (signedOut(result.status)) return
        if (result.status !== 200) {
          toast(errorText(result.body), 'error')
          return
        }
        toast('Link restored', 'success')
        update(linkOf(result.body))
      })()
    })
    const until = link.restoreUntil ? formatDate(link.restoreUntil, timeZone) : ''
    return emptyCard(
      'trash-2',
      'This link is deleted',
      `${stopped} You can restore it until ${until}.`,
      restore,
    )
  }

  function draw(): void {
    clear(root)
    root.append(header())
    const kind = linkNotice(link)
    if (kind === 'deleted') {
      root.append(deletedCard())
      return
    }
    const held = kind === 'hold' || kind === 'hold-blocklist' || kind === 'admin'
    const readOnly = (held && !me.isAdmin) || kind === 'removed'
    const box = notice(kind)
    if (box) root.append(box)
    const side = h('div', { class: 'space-y-6 min-w-0' }, statsCard)
    if (!readOnly) side.append(manageCard())
    root.append(
      h(
        'div',
        { class: 'grid lg:grid-cols-3 gap-6' },
        h(
          'div',
          { class: 'lg:col-span-2 space-y-6 min-w-0' },
          destinationCard(readOnly),
          safetyCard(link, timeZone),
        ),
        side,
      ),
    )
  }

  draw()

  const range = presetRange(7, new Date(), timeZone)
  const stats = await api(`${path}/stats${statsQuery(range.from, range.to)}`)
  if (signedOut(stats.status)) return
  if (stats.status !== 200) {
    statsBody.textContent = 'Stats unavailable'
    return
  }
  drawStats(statsBody, stats.body as StatsBody)
}
