import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../app/src/me.js'
import { asElement, byTag, flush, installFakeDom, type FakeNode } from './helpers/fake-dom.js'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('../app/src/api.js', () => ({ api: apiMock }))

const { linkNotice, liveSwitchText, renderEditLink } = await import('../app/src/link-form-view.js')

const webrisk = { source: 'webrisk' as const, notice: 'Flagged by Web Risk.', at: '2026-11-10' }

describe('linkNotice', () => {
  it('puts deleted before a safety hold', () => {
    expect(linkNotice({ status: 'disabled', deletedAt: 'x', safetyDisabled: webrisk })).toBe(
      'deleted',
    )
  })

  it('names a blocklist hold apart from other holds', () => {
    const hold = { ...webrisk, source: 'blocklist' as const }
    expect(linkNotice({ status: 'disabled', safetyDisabled: hold })).toBe('hold-blocklist')
  })

  it('puts a safety hold before an admin disable', () => {
    expect(linkNotice({ status: 'disabled', safetyDisabled: webrisk, adminDisabled: true })).toBe(
      'hold',
    )
  })

  it('maps the remaining states in order', () => {
    expect(linkNotice({ status: 'disabled', adminDisabled: true, ownerDisabled: true })).toBe(
      'admin',
    )
    expect(linkNotice({ status: 'removed', ownerDisabled: true })).toBe('removed')
    expect(linkNotice({ status: 'disabled', ownerDisabled: true })).toBe('paused')
    expect(linkNotice({ status: 'active' })).toBe('none')
  })
})

describe('liveSwitchText', () => {
  it('names a live link and how to pause it', () => {
    expect(liveSwitchText(false)).toEqual({
      title: 'Link is live',
      text: 'Switch off to pause it: visitors see a “link disabled” page. You can switch it back on any time.',
    })
  })

  it('names a paused link and how to resume it', () => {
    expect(liveSwitchText(true)).toEqual({
      title: 'Link is paused',
      text: 'Switch on to start redirecting visitors again.',
    })
  })
})

describe('renderEditLink admin notice', () => {
  let root: FakeNode

  function me(contactForm: boolean): Me {
    return {
      email: 'sam@example.com',
      name: 'Sam',
      googleSub: 'sub-1',
      state: 'member',
      isAdmin: false,
      domain: 'example.com',
      contactEmail: 'help@example.com',
      requestReasonMaxChars: 500,
      requestsOpen: true,
      contactForm,
      settings: {
        timeZone: 'UTC',
        linksPerUserPerDay: 10,
        openInvitesPerMember: 3,
        inviteExpiryDays: 7,
        deletedLinkRecoveryDays: 30,
        deletedAccountRecoveryDays: 14,
        editCooldownHours: 1,
        recheckIntervalDays: 7,
        maxRedirectHops: 5,
        pendingRequestDays: 30,
        rejectionCooldownDays: 30,
      },
    }
  }

  async function render(contactForm: boolean): Promise<FakeNode> {
    apiMock.mockReset()
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: {
        link: {
          code: 'abc',
          status: 'disabled',
          createdAt: '2026-11-10T00:00:00Z',
          adminDisabled: true,
        },
      },
    })
    apiMock.mockResolvedValue({ status: 500, body: { error: 'unavailable' } })
    await renderEditLink(asElement(root), {
      me: me(contactForm),
      route: { name: 'edit', code: 'abc' },
      onSignedOut: () => undefined,
    })
    await flush()
    return root
  }

  beforeEach(() => {
    ;({ root } = installFakeDom('#/links/abc'))
  })

  it('links to the contact form instead of the address when it is on', async () => {
    const text = (await render(true)).textContent
    expect(text).toContain('If you think this is a mistake, use the contact form.')
    expect(text).not.toContain('help@example.com')
    expect(text).not.toContain('mailto:')
    expect(byTag(root, 'a').map((a) => a.attrs.href)).toContain('https://example.com/contact')
  })

  it('shows the contact address when the form is off', async () => {
    const text = (await render(false)).textContent
    expect(text).toContain('Contact help@example.com if you think this is a mistake.')
  })
})

describe('renderEditLink deleted link', () => {
  let root: FakeNode

  async function render(deletedBy: 'admin' | undefined, isAdmin: boolean): Promise<string> {
    ;({ root } = installFakeDom('#/links/abc'))
    apiMock.mockReset()
    apiMock.mockResolvedValueOnce({
      status: 200,
      body: {
        link: {
          code: 'abc',
          status: 'disabled',
          createdAt: '2026-11-10T00:00:00Z',
          deletedAt: '2026-12-01T00:00:00Z',
          restoreUntil: '2026-12-08T00:00:00Z',
          ...(deletedBy ? { deletedBy } : {}),
        },
      },
    })
    apiMock.mockResolvedValue({ status: 500, body: { error: 'unavailable' } })
    const me: Me = {
      email: 'sam@example.com',
      name: 'Sam',
      googleSub: 'sub-1',
      state: 'member',
      isAdmin,
      domain: 'example.com',
      contactEmail: 'help@example.com',
      requestReasonMaxChars: 500,
      requestsOpen: true,
      contactForm: false,
      settings: {
        timeZone: 'UTC',
        linksPerUserPerDay: 10,
        openInvitesPerMember: 3,
        inviteExpiryDays: 7,
        deletedLinkRecoveryDays: 7,
        deletedAccountRecoveryDays: 14,
        editCooldownHours: 1,
        recheckIntervalDays: 7,
        maxRedirectHops: 5,
        pendingRequestDays: 30,
        rejectionCooldownDays: 30,
      },
    }
    await renderEditLink(asElement(root), {
      me,
      route: { name: 'edit', code: 'abc' },
      onSignedOut: () => undefined,
    })
    await flush()
    return root.textContent
  }

  it('offers restore for a link the member deleted', async () => {
    const text = await render(undefined, false)
    expect(text).toContain('This link is deleted')
    expect(text).toContain('Restore link')
  })

  it('offers no restore to the member for a link an admin removed', async () => {
    const text = await render('admin', false)
    expect(text).toContain('This link was removed')
    expect(text).toContain('An admin removed it, so it cannot be restored.')
    expect(text).not.toContain('Restore link')
  })

  it('still offers restore to the admin', async () => {
    const text = await render('admin', true)
    expect(text).toContain('Restore link')
  })
})
