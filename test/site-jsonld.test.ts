import { describe, expect, it } from 'vitest'
import { loadSiteContent, NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { renderSite, SITE_DIR, type SiteValues } from '../lib/site-bucket.js'

const values = (site: LoadedSite): SiteValues => ({
  domain: 'example.com',
  contactEmail: 'c@example.com',
  operatorName: 'Example Operator',
  mailDomain: 'mail.example.com',
  limits: {
    inviteExpiryDays: 3,
    inviteMemoryDays: 90,
    pendingRequestDays: 14,
    rejectionCooldownDays: 30,
    strangerCleanupDays: 7,
    deletedLinkRecoveryDays: 7,
    deletedAccountRecoveryDays: 1,
    editCooldownHours: 24,
    recheckIntervalDays: 7,
    contactMessageDays: 90,
    linksPerUserPerDay: 20,
    linkChecksPerMemberPerDay: 150,
    mcpCallsPerMemberPerMinute: 20,
    mcpCallsPerMemberPerHour: 100,
    mcpCallsPerMemberPerDay: 200,
    mcpStatsCallsPerMemberPerDay: 50,
    mcpConnectionsPerMember: 3,
  },
  appHost: 'app.example.com',
  invitesEnabled: true,
  emailsEnabled: false,
  passUtmTags: true,
  site,
  year: 2026,
})

const LD_BLOCK = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g

interface Graph {
  '@context': string
  '@graph': Record<string, unknown>[]
}

const blocks = (html: string | undefined): string[] =>
  [...(html ?? '').matchAll(LD_BLOCK)].map((match) => match[1] ?? '')

const graphOf = (html: string | undefined): Graph => {
  const found = blocks(html)
  expect(found).toHaveLength(1)
  return JSON.parse(found[0] ?? '') as Graph
}

const node = (graph: Graph, type: string): Record<string, unknown> | undefined =>
  graph['@graph'].find((item) => item['@type'] === type)

const types = (graph: Graph): unknown[] => graph['@graph'].map((item) => item['@type'])

const fixture = loadSiteContent('test/fixtures/site.json')

describe('JSON-LD, neutral', () => {
  const site = renderSite(SITE_DIR, values(NEUTRAL_SITE))

  it('describes the home page with breadcrumbs, site, organization, source and FAQ', () => {
    const graph = graphOf(site.get('index.html'))
    expect(graph['@context']).toBe('https://schema.org')
    expect(types(graph)).toEqual([
      'BreadcrumbList',
      'WebSite',
      'Organization',
      'SoftwareSourceCode',
      'FAQPage',
    ])
    expect(node(graph, 'BreadcrumbList')?.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://example.com/' },
    ])
    expect(node(graph, 'WebSite')).toEqual({
      '@type': 'WebSite',
      name: 'example.com',
      url: 'https://example.com/',
    })
    expect(node(graph, 'Organization')).toEqual({
      '@type': 'Organization',
      name: 'example.com',
      url: 'https://example.com/',
      logo: 'https://example.com/site/assets/brand/icon-512.png',
    })
    expect(node(graph, 'SoftwareSourceCode')).toMatchObject({
      name: 'aws-shortlinks-analytics',
      license: 'https://opensource.org/licenses/MIT',
      programmingLanguage: 'TypeScript',
    })
    const faq = node(graph, 'FAQPage')?.mainEntity as Record<string, unknown>[]
    expect(faq).toHaveLength(4)
    expect(faq[0]).toMatchObject({
      '@type': 'Question',
      name: 'Is a link safe?',
      acceptedAnswer: { '@type': 'Answer' },
    })
  })

  it('gives each other indexed page a two-step breadcrumb and its page type', () => {
    const expected: [string, string, string, string][] = [
      ['about.html', 'AboutPage', 'About', 'https://example.com/about'],
      ['terms.html', 'WebPage', 'Terms', 'https://example.com/terms'],
      ['privacy.html', 'WebPage', 'Privacy', 'https://example.com/privacy'],
    ]
    for (const [file, type, name, url] of expected) {
      const graph = graphOf(site.get(file))
      expect(types(graph), file).toEqual(['BreadcrumbList', type])
      expect(node(graph, 'BreadcrumbList')?.itemListElement, file).toEqual([
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://example.com/' },
        { '@type': 'ListItem', position: 2, name, item: url },
      ])
      expect(node(graph, type)?.url, file).toBe(url)
    }
  })

  it('has no Person on the about page without an operator', () => {
    expect(node(graphOf(site.get('about.html')), 'AboutPage')).not.toHaveProperty('mainEntity')
  })

  it('has no JSON-LD on error pages', () => {
    for (const file of ['404.html', 'link-disabled.html', 'link-removed.html']) {
      expect(blocks(site.get(file)), file).toHaveLength(0)
    }
  })
})

describe('JSON-LD, with fixture content', () => {
  const withPhoto: LoadedSite = {
    content: {
      ...fixture.content,
      operator: { ...fixture.content.operator, photo: 'me.png' },
      home: { extraFaq: [{ q: 'Extra?', a: 'Yes.' }] },
    },
    images: new Map([
      [
        'me.png',
        {
          name: 'me.png',
          bytes: Buffer.from('png'),
          width: 1,
          height: 1,
        },
      ],
    ]),
  }
  const site = renderSite(SITE_DIR, values(withPhoto))
  const socials = ['https://github.com/example', 'https://www.linkedin.com/in/example']

  it('adds the operator as a Person on the about page', () => {
    expect(node(graphOf(site.get('about.html')), 'AboutPage')?.mainEntity).toEqual({
      '@type': 'Person',
      name: 'Example Operator',
      url: 'https://example.com',
      image: 'https://example.com/site/assets/custom/me.png',
      sameAs: socials,
    })
  })

  it('links the organization to the operator socials and counts extra FAQ', () => {
    const graph = graphOf(site.get('index.html'))
    expect(node(graph, 'Organization')?.sameAs).toEqual(socials)
    expect(node(graph, 'SoftwareSourceCode')?.codeRepository).toBe(
      'https://github.com/example/aws-shortlinks-analytics',
    )
    const faq = node(graph, 'FAQPage')?.mainEntity as Record<string, unknown>[]
    expect(faq).toHaveLength(5)
    expect(faq[4]).toEqual({
      '@type': 'Question',
      name: 'Extra?',
      acceptedAnswer: { '@type': 'Answer', text: 'Yes.' },
    })
  })
})

describe('JSON-LD escaping', () => {
  const hostile = '</script><b> {{SITE_NAME}} \u2028'
  const render = () =>
    renderSite(
      SITE_DIR,
      values({ content: { home: { extraFaq: [{ q: 'Odd?', a: hostile }] } }, images: new Map() }),
    )

  it('cannot be closed or expanded by content', () => {
    expect(render).not.toThrow()
    const html = render().get('index.html') ?? ''
    const [block] = blocks(html)
    expect(block).toContain('\\u003c/script\\u003e')
    expect(block).toContain('{{SITE_NAME}}')
    expect(block).toContain('\\u2028')
    expect(block).not.toMatch(/[<>&\u2028\u2029]/)
    const faq = node(graphOf(html), 'FAQPage')?.mainEntity as Record<string, unknown>[]
    expect(faq[4]?.acceptedAnswer).toEqual({ '@type': 'Answer', text: hostile })
  })
})

describe('JSON-LD with dollar patterns', () => {
  const answer = "Costs $& and $' and $$ and $1"

  it('keeps $ replacement patterns literal and the page well-formed', () => {
    const html =
      renderSite(
        SITE_DIR,
        values({
          content: { home: { extraFaq: [{ q: 'Price?', a: answer }] } },
          images: new Map(),
        }),
      ).get('index.html') ?? ''
    expect(html.match(/<\/head>/g)).toHaveLength(1)
    expect(html.match(/<html/g)).toHaveLength(1)
    const faq = node(graphOf(html), 'FAQPage')?.mainEntity as Record<string, unknown>[]
    expect(faq[4]?.acceptedAnswer).toEqual({ '@type': 'Answer', text: answer })
  })
})
