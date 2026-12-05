import { pageHeader } from './ui/page.js'
import { emptyCard } from './ui/rows.js'
import type { View } from './view.js'

export const renderAccessDenied: View = (root) => {
  root.append(
    pageHeader({ title: 'Access denied', back: { href: '#/', label: 'My links' } }),
    emptyCard('lock', 'Admins only', 'Only an admin can open this page.'),
  )
  return Promise.resolve()
}
