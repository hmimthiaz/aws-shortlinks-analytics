import { canonicalPath } from '../../src/shared/site-pages.js'
import { faqItems, plainText } from './faq.js'
import type { PageContext } from './sections.js'

type Node = Record<string, unknown>

const CRUMB_NAMES: Readonly<Record<string, string>> = {
  'about.html': 'About',
  'contact.html': 'Contact',
  'terms.html': 'Terms',
  'privacy.html': 'Privacy',
}

const PAGE_TYPES: Readonly<Record<string, string>> = {
  'about.html': 'AboutPage',
  'contact.html': 'ContactPage',
  'terms.html': 'WebPage',
  'privacy.html': 'WebPage',
}

function breadcrumbs(ctx: PageContext, home: string, url: string): Node {
  const items: Node[] = [{ '@type': 'ListItem', position: 1, name: 'Home', item: home }]
  const name = CRUMB_NAMES[ctx.file]
  if (name) items.push({ '@type': 'ListItem', position: 2, name, item: url })
  return { '@type': 'BreadcrumbList', itemListElement: items }
}

function socialUrls(ctx: PageContext): string[] {
  return (ctx.values.site.content.operator?.socials ?? []).map(({ url }) => url)
}

function withSameAs(node: Node, urls: string[]): Node {
  return urls.length > 0 ? { ...node, sameAs: urls } : node
}

function homeNodes(ctx: PageContext, home: string): Node[] {
  const { domain } = ctx.values
  return [
    { '@type': 'WebSite', name: domain, url: home },
    withSameAs(
      {
        '@type': 'Organization',
        name: domain,
        url: home,
        logo: `https://${domain}/site/assets/brand/icon-512.png`,
      },
      socialUrls(ctx),
    ),
    {
      '@type': 'SoftwareSourceCode',
      name: 'aws-shortlinks-analytics',
      codeRepository: ctx.sourceUrl,
      license: 'https://opensource.org/licenses/MIT',
      programmingLanguage: 'TypeScript',
    },
    {
      '@type': 'FAQPage',
      mainEntity: faqItems(ctx).map((item) => ({
        '@type': 'Question',
        name: plainText(item.q),
        acceptedAnswer: { '@type': 'Answer', text: item.text },
      })),
    },
  ]
}

function person(ctx: PageContext): Node | undefined {
  const { domain, operatorName, site } = ctx.values
  const { operator, about } = site.content
  if (!operator) return undefined
  const photo = operator.photo === undefined ? undefined : site.images.get(operator.photo)
  return withSameAs(
    {
      '@type': 'Person',
      name: about?.signature ?? operatorName,
      ...(operator.url ? { url: operator.url } : {}),
      ...(photo ? { image: `https://${domain}/site/assets/custom/${photo.name}` } : {}),
    },
    socialUrls(ctx),
  )
}

function pageNode(ctx: PageContext, url: string): Node | undefined {
  const type = PAGE_TYPES[ctx.file]
  if (!type) return undefined
  const node: Node = { '@type': type, url }
  const mainEntity = ctx.file === 'about.html' ? person(ctx) : undefined
  return mainEntity ? { ...node, mainEntity } : node
}

function escapeScriptJson(json: string): string {
  return json.replace(
    /[<>&\u2028\u2029]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}

export function jsonLd(ctx: PageContext): string {
  const path = canonicalPath(ctx.file)
  if (path === undefined) throw new Error(`No JSON-LD for ${ctx.file}`)
  const { domain } = ctx.values
  const home = `https://${domain}/`
  const url = `https://${domain}${path}`
  const graph: Node[] = [breadcrumbs(ctx, home, url)]
  if (path === '/') graph.push(...homeNodes(ctx, home))
  const page = pageNode(ctx, url)
  if (page) graph.push(page)
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })
  return `<script type="application/ld+json">${escapeScriptJson(json)}</script>`
}
