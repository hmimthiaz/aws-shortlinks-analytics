import type { Me } from './me.js'
import type { Route } from './route.js'

export interface ViewContext {
  me: Me
  route: Route
  onSignedOut: () => void
}

export type View = (root: HTMLElement, ctx: ViewContext) => Promise<void>
