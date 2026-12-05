import { renderAccessDenied } from './access-denied-view.js'
import { renderAccount } from './account-view.js'
import { renderAdminBlocks } from './admin-blocks-view.js'
import { renderAdminLinks } from './admin-links-view.js'
import { renderAdminMember } from './admin-member-view.js'
import { renderAdminMembers } from './admin-members-view.js'
import { renderAdminMessages } from './admin-messages-view.js'
import { renderAdminRequests } from './admin-requests-view.js'
import { renderBlocklist } from './blocklist-view.js'
import { renderInvites } from './invites-view.js'
import { renderEditLink, renderNewLink } from './link-form-view.js'
import { renderLinks } from './links-view.js'
import type { Me } from './me.js'
import type { Route } from './route.js'
import { renderStats } from './stats-view.js'
import type { View } from './view.js'

const VIEWS: Record<Route['name'], { view: View; adminOnly: boolean }> = {
  list: { view: renderLinks, adminOnly: false },
  deleted: { view: renderLinks, adminOnly: false },
  new: { view: renderNewLink, adminOnly: false },
  invites: { view: renderInvites, adminOnly: false },
  account: { view: renderAccount, adminOnly: false },
  edit: { view: renderEditLink, adminOnly: false },
  stats: { view: renderStats, adminOnly: false },
  blocklist: { view: renderBlocklist, adminOnly: true },
  adminLinks: { view: renderAdminLinks, adminOnly: true },
  adminRequests: { view: renderAdminRequests, adminOnly: true },
  adminMembers: { view: renderAdminMembers, adminOnly: true },
  adminMember: { view: renderAdminMember, adminOnly: true },
  adminBlocks: { view: renderAdminBlocks, adminOnly: true },
  adminMessages: { view: renderAdminMessages, adminOnly: true },
}

export function viewFor(route: Route, me: Me): View {
  const { view, adminOnly } = VIEWS[route.name]
  return adminOnly && !me.isAdmin ? renderAccessDenied : view
}
