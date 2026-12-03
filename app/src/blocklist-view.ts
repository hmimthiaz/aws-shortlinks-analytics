import { api } from './api.js'
import { h } from './dom.js'
import { errorText, formatDate } from './format.js'
import { busy } from './ui/busy.js'
import { confirmDialog } from './ui/confirm.js'
import { openDialog } from './ui/dialog.js'
import { applyServerError, checkAll, field, formAlert } from './ui/field.js'
import { icon, type IconName } from './ui/icons.js'
import { mountList } from './ui/list.js'
import { noteLine, pageHeader } from './ui/page.js'
import { emptyState, row } from './ui/rows.js'
import { blocklistDomainError, destinationError, shortReasonError } from './ui/rules.js'
import { toast } from './ui/toast.js'
import type { ViewContext } from './view.js'
import { memberSettings } from './me.js'

type Tab = 'active' | 'drafts' | 'removed'
type EntryState = 'preview' | 'active' | 'removed'
type Kind = 'domain' | 'address'

interface Entry {
  entryId: string
  kind: Kind
  value: string
  type: string
  reason: string
  addedBy: string
  createdAt: string
  state: EntryState
  confirmedAt?: string
  removedAt?: string
  previewCount?: number
  disabledCount?: number
  privateSuffix?: boolean
}

const POLL_MS = 2000
const MAX_POLLS = 30
const ENDPOINT = '/api/admin/blocklist'

const TYPES: [string, string][] = [
  ['shortener', 'Shortener'],
  ['phishing', 'Phishing'],
  ['malware', 'Malware'],
  ['spam', 'Spam'],
  ['other', 'Other'],
]

const TYPE_ICON: Record<string, IconName> = {
  shortener: 'link-2',
  phishing: 'fish',
  malware: 'bug',
  spam: 'mail-warning',
  other: 'circle-help',
}

const TABS: Record<Tab, { label: string; state: EntryState; href: string; note: string }> = {
  active: {
    label: 'Active',
    state: 'active',
    href: '#/blocklist',
    note: 'These are enforced now: new links to them are refused, and matching links were disabled.',
  },
  drafts: {
    label: 'Drafts',
    state: 'preview',
    href: '#/blocklist/drafts',
    note: 'Drafts aren’t enforced yet. Check how many links each would disable, then activate or discard it.',
  },
  removed: {
    label: 'Removed',
    state: 'removed',
    href: '#/blocklist/removed',
    note: 'No longer enforced. Links they disabled stay disabled until you re-enable them.',
  },
}

const VALUE_COPY: Record<Kind, { label: string; help: string; placeholder: string }> = {
  domain: {
    label: 'Domain',
    help: 'Blocks the domain and every subdomain, e.g. example.com',
    placeholder: 'example.com',
  },
  address: {
    label: 'Address',
    help: 'Blocks this exact address only, e.g. https://example.com/page',
    placeholder: 'https://example.com/page',
  },
}

export function linksText(n: number): string {
  return `${n} ${n === 1 ? 'link' : 'links'}`
}

export function entryValueError(kind: Kind, value: string, ownDomain: string): string {
  if (kind === 'address') return destinationError(value, ownDomain)
  const error = blocklistDomainError(value)
  if (error) return error
  const host = value.trim().toLowerCase()
  const own = ownDomain.toLowerCase()
  if (host === own || host.endsWith(`.${own}`)) return `You can’t block ${ownDomain} itself.`
  return ''
}

export function rowSummary(entry: Entry): string | undefined {
  if (entry.state === 'preview')
    return entry.previewCount === undefined
      ? undefined
      : `Would disable ${linksText(entry.previewCount)}`
  if (entry.state === 'active') return `Disabled ${linksText(entry.disabledCount ?? 0)}`
  return undefined
}

// Nothing to re-enable when the entry disabled no links.
export function canReenable(entry: Entry): boolean {
  return entry.state === 'removed' && (entry.disabledCount ?? 0) > 0
}

function errorCode(body: unknown): string {
  if (typeof body !== 'object' || body === null) return ''
  const { error } = body as { error?: unknown }
  return typeof error === 'string' ? error : ''
}

function actionButton(className: string, iconName: IconName, label: string): HTMLButtonElement {
  return h(
    'button',
    { type: 'button', class: className, 'aria-label': label },
    icon(iconName),
    h('span', { class: 'hidden sm:inline' }, label),
  ) as HTMLButtonElement
}

export function renderBlocklist(root: HTMLElement, ctx: ViewContext): Promise<void> {
  const { me, onSignedOut } = ctx
  const { timeZone } = memberSettings(me)
  const tab: Tab = ctx.route.name === 'blocklist' ? ctx.route.tab : 'active'
  const config = TABS[tab]
  let polls = 0
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let pollReload: (() => void) | undefined
  let countingLabels: HTMLElement[] = []

  async function send(path: string, method: string): Promise<{ status: number; body: unknown }> {
    const res = await api(path, { method })
    if (res.status === 401) onSignedOut()
    return res
  }

  function entryPath(entry: Entry, action = ''): string {
    return `${ENDPOINT}/${encodeURIComponent(entry.entryId)}${action}`
  }

  function pollTick(): void {
    pollTimer = undefined
    countingLabels = countingLabels.filter((label) => label.isConnected)
    if (!root.isConnected || countingLabels.length === 0 || !pollReload) return
    polls += 1
    pollReload()
  }

  function schedulePoll(reload: () => void): void {
    pollReload = reload
    if (pollTimer !== undefined || polls >= MAX_POLLS) return
    pollTimer = setTimeout(pollTick, POLL_MS)
  }

  function counting(reload: () => void): HTMLElement {
    if (polls >= MAX_POLLS)
      return h('span', { class: 'text-xs text-base-content/60' }, 'Still counting. Reload later.')
    const label = h(
      'span',
      { class: 'inline-flex items-center gap-2 text-base-content/60 whitespace-nowrap text-xs' },
      icon('loader-circle', 'size-4 animate-spin'),
      'Counting matching links…',
    )
    countingLabels.push(label)
    schedulePoll(reload)
    return label
  }

  function activate(entry: Entry, reload: () => void): void {
    const body = h(
      'span',
      {},
      h('b', {}, String(entry.previewCount ?? 0)),
      ` existing ${entry.previewCount === 1 ? 'link is' : 'links are'} disabled now, and new links to `,
      h('span', { class: 'mono break-all' }, entry.value),
      ' are refused.',
    )
    confirmDialog({
      title: 'Activate this entry?',
      body,
      confirmLabel: 'Activate',
      onConfirm: async () => {
        const res = await send(entryPath(entry, '/confirm'), 'POST')
        if (res.status === 401) return undefined
        if (res.status === 200) {
          toast('Blocklist entry active', 'success')
          reload()
          return undefined
        }
        if (res.status === 409) {
          toast(errorText(res.body), 'error')
          reload()
          return undefined
        }
        return errorText(res.body)
      },
    })
  }

  function discard(entry: Entry, button: HTMLButtonElement, reload: () => void): void {
    const restore = busy(button, 'Discarding…')
    void send(entryPath(entry), 'DELETE').then((res) => {
      if (res.status === 401) return
      if (res.status === 200) {
        toast('Draft deleted', 'info')
        reload()
        return
      }
      restore()
      toast(errorText(res.body), 'error')
    })
  }

  function remove(entry: Entry, reload: () => void): void {
    confirmDialog({
      title: 'Remove this entry?',
      body: 'New links to it are allowed again. Links it already disabled stay disabled until you re-enable them.',
      confirmLabel: 'Remove',
      danger: false,
      onConfirm: async () => {
        const res = await send(entryPath(entry), 'DELETE')
        if (res.status === 401) return undefined
        if (res.status !== 200) return errorText(res.body)
        toast('Entry removed', 'info')
        reload()
        return undefined
      },
    })
  }

  function reenable(entry: Entry, button: HTMLButtonElement): void {
    const restore = busy(button, 'Starting…')
    void send(entryPath(entry, '/reenable'), 'POST').then((res) => {
      restore()
      if (res.status === 401) return
      if (res.status === 202) {
        toast('Re-enabling in the background. Links work again within about 2 minutes.', 'info')
        return
      }
      toast(errorText(res.body), 'error')
    })
  }

  function rowEnd(entry: Entry, reload: () => void): Node[] {
    if (entry.state === 'preview' && entry.previewCount === undefined) return [counting(reload)]
    const end: Node[] = []
    const summary = rowSummary(entry)
    if (summary) end.push(h('span', { class: 'text-xs text-base-content/60 mr-2' }, summary))
    if (entry.state === 'preview') {
      const discardButton = actionButton('btn btn-xs btn-ghost', 'x', 'Discard')
      discardButton.addEventListener('click', () => discard(entry, discardButton, reload))
      const activateButton = actionButton('btn btn-xs btn-error', 'shield-ban', 'Activate')
      activateButton.addEventListener('click', () => activate(entry, reload))
      end.push(discardButton, activateButton)
    } else if (entry.state === 'active') {
      const removeButton = actionButton('btn btn-xs btn-ghost', 'archive', 'Remove')
      removeButton.addEventListener('click', () => remove(entry, reload))
      end.push(removeButton)
    } else if (canReenable(entry)) {
      const reenableButton = actionButton(
        'btn btn-xs',
        'rotate-ccw',
        `Re-enable ${linksText(entry.disabledCount ?? 0)}`,
      )
      reenableButton.addEventListener('click', () => reenable(entry, reenableButton))
      end.push(reenableButton)
    }
    return end
  }

  function renderRow(entry: Entry, reload: () => void): HTMLElement {
    const removed = entry.state === 'removed' && entry.removedAt !== undefined
    const date = formatDate(removed ? (entry.removedAt ?? '') : entry.createdAt, timeZone)
    return row({
      lead: h(
        'div',
        {
          class: 'w-9 h-9 rounded-full bg-base-200 grid place-items-center text-base-content/70',
        },
        icon(TYPE_ICON[entry.type] ?? 'hash'),
      ),
      title: [h('span', { class: 'mono font-medium break-all' }, entry.value)],
      meta: [
        entry.kind === 'domain' ? 'Domain + subdomains' : 'Single address',
        entry.type,
        h(
          'span',
          { class: 'inline-block max-w-48 sm:max-w-xs truncate align-bottom', title: entry.reason },
          entry.reason,
        ),
        h(
          'span',
          { title: `Added by ${entry.addedBy}` },
          `${removed ? 'Removed' : 'Added'} ${date}`,
        ),
      ],
      actions: rowEnd(entry, reload),
    })
  }

  function addButton(): HTMLButtonElement {
    const button = actionButton('btn btn-primary btn-sm', 'plus', 'Add entry')
    button.addEventListener('click', openForm)
    return button
  }

  const listSlot = h('div')

  function mount(): void {
    const listRoot = h('div')
    listSlot.replaceChildren(listRoot)
    countingLabels = []
    mountList<Entry>(listRoot, {
      endpoint: ENDPOINT,
      baseParams: { state: config.state },
      tabs: (Object.keys(TABS) as Tab[]).map((key) => ({
        href: TABS[key].href,
        label: TABS[key].label,
        countKey: TABS[key].state,
        active: key === tab,
      })),
      searchPlaceholder: 'Search domain, address or reason',
      filter: { param: 'category', label: 'All categories', options: TYPES },
      noun: ['entry', 'entries'],
      note: noteLine(config.note),
      renderRow,
      empty: () =>
        emptyState(
          'shield',
          `No ${config.label.toLowerCase()} entries`,
          tab === 'drafts'
            ? 'Entries you add start here.'
            : tab === 'removed'
              ? 'Entries you remove appear here.'
              : 'Domains and addresses you block appear here.',
          tab === 'active' ? addButton() : undefined,
        ),
      onSignedOut,
    })
  }

  function openForm(): void {
    let kind: Kind = 'domain'
    const alert = formAlert()

    const kindGroup = h('div', { class: 'join w-full' })
    for (const [value, label] of [
      ['domain', 'Whole domain'],
      ['address', 'Single address'],
    ] as const) {
      const radio = h('input', {
        class: 'join-item btn btn-sm flex-1',
        type: 'radio',
        name: 'bl-kind',
        value,
        'aria-label': label,
      }) as HTMLInputElement
      radio.checked = value === 'domain'
      kindGroup.append(radio)
    }
    const kindField = h(
      'fieldset',
      { class: 'fieldset' },
      h('legend', { class: 'fieldset-legend text-sm font-medium pb-1' }, 'Block a'),
      kindGroup,
    )

    const valueInput = h('input', {
      type: 'text',
      class: 'input w-full mono',
      placeholder: VALUE_COPY.domain.placeholder,
      autocomplete: 'off',
    }) as HTMLInputElement
    const valueField = field({
      id: 'bl-value',
      label: VALUE_COPY.domain.label,
      help: VALUE_COPY.domain.help,
      control: valueInput,
      validate: (value) => entryValueError(kind, value, me.domain),
    })

    const typeSelect = h('select', { class: 'select w-full' }) as HTMLSelectElement
    for (const [value, label] of TYPES) typeSelect.append(h('option', { value }, label))
    const typeField = field({ id: 'bl-type', label: 'Category', control: typeSelect })

    const reasonInput = h('input', {
      type: 'text',
      class: 'input w-full',
      maxlength: '500',
    }) as HTMLInputElement
    const reasonField = field({
      id: 'bl-reason',
      label: 'Reason',
      help: 'Why this is blocked. Shown to admins only.',
      counter: 500,
      control: reasonInput,
      validate: (value) => shortReasonError(value, true),
    })

    const suffixBox = h('input', {
      type: 'checkbox',
      class: 'checkbox checkbox-sm',
    }) as HTMLInputElement
    const suffixError = h(
      'div',
      { class: 'text-xs text-error mt-1' },
      'Tick the box to block every site under this suffix.',
    )
    suffixError.hidden = true
    const suffix = h(
      'div',
      { class: 'mt-2' },
      h(
        'div',
        { role: 'alert', class: 'alert alert-warning alert-soft' },
        icon('triangle-alert'),
        h(
          'div',
          {},
          h('div', { class: 'font-medium' }, 'This is a shared platform suffix'),
          h(
            'div',
            { class: 'text-xs' },
            'Many unrelated sites live under it (like github.io). Blocking it blocks all of them.',
          ),
          h(
            'label',
            { class: 'flex items-center gap-2 mt-2 cursor-pointer' },
            suffixBox,
            'Block every site under this suffix',
          ),
          suffixError,
        ),
      ),
    )
    suffix.hidden = true

    function resetSuffix(): void {
      suffix.hidden = true
      suffixBox.checked = false
      suffixError.hidden = true
    }

    const legend = valueField.root.querySelector('legend')
    const hint = valueField.root.querySelector('.field-hint')
    kindGroup.addEventListener('change', () => {
      kind = kindGroup.querySelector<HTMLInputElement>('input:checked')?.value as Kind
      const copy = VALUE_COPY[kind]
      if (legend) legend.textContent = copy.label
      if (hint) hint.textContent = copy.help
      valueInput.placeholder = copy.placeholder
      valueField.clearError()
      resetSuffix()
    })
    valueInput.addEventListener('input', resetSuffix)
    suffixBox.addEventListener('change', () => {
      if (suffixBox.checked) suffixError.hidden = true
    })

    const cancel = h(
      'button',
      { type: 'button', class: 'btn btn-sm btn-ghost', 'data-cancel': '' },
      'Cancel',
    )
    const submit = h(
      'button',
      { type: 'submit', class: 'btn btn-primary btn-sm' },
      icon('plus'),
      'Add as draft',
    ) as HTMLButtonElement
    const form = h(
      'form',
      { class: 'mt-2', novalidate: '' },
      alert.el,
      kindField,
      valueField.root,
      typeField.root,
      reasonField.root,
      suffix,
      h('div', { class: 'modal-action' }, cancel, submit),
    )

    const dialog = openDialog([
      h('h3', { class: 'font-semibold text-base' }, 'Add to blocklist'),
      h(
        'p',
        { class: 'text-base-content/60 text-xs mt-1' },
        'It’s saved as a draft first, so you can see what it would disable before it takes effect.',
      ),
      form,
    ])
    cancel.addEventListener('click', () => dialog.close())

    async function save(): Promise<void> {
      const payload: Record<string, unknown> = {
        kind,
        value: valueInput.value.trim(),
        type: typeSelect.value,
        reason: reasonInput.value.trim(),
      }
      if (!suffix.hidden) payload.confirmPrivateSuffix = true
      const restore = busy(submit, 'Adding…')
      const res = await api(ENDPOINT, { method: 'POST', body: payload })
      restore()
      if (res.status === 401) {
        dialog.close()
        onSignedOut()
        return
      }
      if (res.status === 200 || res.status === 201) {
        dialog.close()
        toast('Draft added. Counting matching links…', 'info')
        if (tab === 'drafts') {
          polls = 0
          mount()
        } else location.hash = TABS.drafts.href
        return
      }
      const code = errorCode(res.body)
      if (code === 'confirm_private_suffix') {
        suffix.hidden = false
        suffixBox.focus()
        return
      }
      if (code === 'entry_exists') {
        valueField.setError('This entry is already on the blocklist.')
        valueInput.focus()
        return
      }
      const handled = applyServerError(res.body, {
        invalid_entry: { field: valueField, text: errorText(res.body) },
        public_suffix: { field: valueField, text: errorText(res.body) },
        own_domain: { field: valueField, text: errorText(res.body) },
      })
      if (handled) valueInput.focus()
      else alert.show(errorText(res.body))
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault()
      alert.clear()
      if (!checkAll([valueField, reasonField])) return
      if (!suffix.hidden && !suffixBox.checked) {
        suffixError.hidden = false
        suffixBox.focus()
        return
      }
      void save()
    })
  }

  root.replaceChildren(
    pageHeader({
      title: 'Blocklist',
      description: 'Domains and addresses nobody can link to.',
      actions: [addButton()],
    }),
    listSlot,
  )
  mount()
  return Promise.resolve()
}
