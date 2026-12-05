import type { HtmlValues, SiteValues } from '../site-bucket.js'
import { renderAboutBuilt, renderAboutPrinciples, renderAboutStory } from './about.js'
import { renderFooter, renderHeader } from './chrome.js'
import { renderContactForm } from './contact.js'
import { renderFaq } from './faq.js'
import { renderFeatures } from './features.js'
import { renderHead } from './head.js'
import { renderClosing, renderHero } from './home.js'
import { renderJoin } from './join.js'
import {
  renderContactRef,
  renderOperatorName,
  renderPrivacyContact,
  renderPrivacyRetention,
  renderPrivacyExtra,
  renderTermsExtra,
  renderTermsIndependenceExtra,
} from './legal.js'
import type { LinkContext } from './inline.js'
import { renderMcpPage, renderPrivacyMcp, renderTermsMcp } from './mcp.js'

export interface PageContext {
  file: string
  values: SiteValues
  link: LinkContext
  html: HtmlValues
  sourceUrl: string
  indexed: boolean
}

export type Section = (ctx: PageContext) => string

export const SECTIONS: Readonly<Record<string, Section>> = {
  head: renderHead,
  header: renderHeader,
  footer: renderFooter,
  'home-hero': renderHero,
  features: renderFeatures,
  'how-to-join': renderJoin,
  faq: renderFaq,
  'home-closing': renderClosing,
  'about-story': renderAboutStory,
  'about-principles': renderAboutPrinciples,
  'about-built': renderAboutBuilt,
  'contact-form': renderContactForm,
  'contact-ref': renderContactRef,
  'operator-name': renderOperatorName,
  'terms-independence-extra': renderTermsIndependenceExtra,
  'terms-extra': renderTermsExtra,
  'privacy-extra': renderPrivacyExtra,
  'privacy-retention': renderPrivacyRetention,
  'privacy-contact': renderPrivacyContact,
  'mcp-page': renderMcpPage,
  'terms-mcp': renderTermsMcp,
  'privacy-mcp': renderPrivacyMcp,
}
