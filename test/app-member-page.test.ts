import { describe, expect, it } from 'vitest'
import { showEmailLine, unusualActivity, type Activity } from '../app/src/admin-member-view.js'

const quiet: Activity = {
  links: 0,
  links7d: 0,
  linksToday: 0,
  flaggedLinks: 0,
  invitesSent: 0,
  invites7d: 0,
  invitesWaiting: 0,
  invitesAccepted: 0,
}

describe('unusualActivity', () => {
  it('flags a member with a flagged link', () => {
    expect(unusualActivity({ ...quiet, flaggedLinks: 1 }, 20)).toBe(true)
  })

  it('flags a member at 80% of the daily limit', () => {
    expect(unusualActivity({ ...quiet, linksToday: 16 }, 20)).toBe(true)
  })

  it('does not flag a member below 80% of the daily limit', () => {
    expect(unusualActivity({ ...quiet, linksToday: 15 }, 20)).toBe(false)
  })

  it('does not flag a quiet member', () => {
    expect(unusualActivity(quiet, 20)).toBe(false)
  })
})

describe('showEmailLine', () => {
  it('shows the email under a stored name', () => {
    expect(showEmailLine({ email: 'a@x.test', name: 'Ann' })).toBe(true)
  })

  it('hides the email when it is already the title', () => {
    expect(showEmailLine({ email: 'a@x.test' })).toBe(false)
  })
})
