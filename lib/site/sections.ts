import type { SiteValues } from '../site-bucket.js'
import { renderFooter, renderHeader } from './chrome.js'
import { renderFeatures } from './features.js'
import { renderHead } from './head.js'
import { renderHero } from './home.js'
import type { LinkContext } from './inline.js'

export interface PageContext {
  file: string
  values: SiteValues
  link: LinkContext
  appUrl: string
  sourceUrl: string
  readmeUrl: string
  indexed: boolean
}

export type Section = (ctx: PageContext) => string

export const SECTIONS: Readonly<Record<string, Section>> = {
  head: renderHead,
  header: renderHeader,
  footer: renderFooter,
  'home-hero': renderHero,
  features: renderFeatures,
}
