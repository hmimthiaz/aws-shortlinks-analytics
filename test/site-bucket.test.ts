import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import {
  DEFAULT_SOURCE_URL,
  SITE_DIR,
  SiteBucket,
  renderSite,
  siteBinaryFiles,
  siteValuesFromConfig,
  type SiteValues,
} from '../lib/site-bucket.js'
import { testApp } from './helpers/app.js'

const values = (domain: string, more: Partial<SiteValues> = {}): SiteValues => ({
  domain,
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
  invitesEnabled: false,
  emailsEnabled: false,
  passUtmTags: true,
  site: NEUTRAL_SITE,
  year: 2026,
  ...more,
})

const repositoryUrl = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    repository: { url: string }
  }
).repository.url
const expectedSourceUrl = repositoryUrl.replace(/^git\+/, '').replace(/\.git$/, '')

const imageSite: LoadedSite = {
  content: {},
  images: new Map([['me.png', { name: 'me.png', bytes: Buffer.from('png'), width: 1, height: 1 }]]),
}

function pageDir(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'site-'))
  writeFileSync(join(dir, 'page.html'), body)
  return dir
}

describe('renderSite', () => {
  const site = renderSite(SITE_DIR, values('example.com'))

  it('gives every Markdown copy exactly one title heading', () => {
    const copies = [...site.entries()].filter(([key]) => key.endsWith('.md'))
    expect(copies.length).toBeGreaterThan(0)
    for (const [key, body] of copies) {
      const titles = body.split('\n').filter((line) => line.startsWith('# '))
      expect(titles, key).toHaveLength(1)
    }
  })

  it('declares a canonical URL on the bare domain for each indexable page', () => {
    const canonical = (key: string) =>
      /<link rel="canonical" href="([^"]*)" \/>/.exec(site.get(key) ?? '')?.[1]
    expect(canonical('index.html')).toBe('https://example.com/')
    expect(canonical('terms.html')).toBe('https://example.com/terms')
    expect(canonical('privacy.html')).toBe('https://example.com/privacy')
    for (const key of ['404.html', 'link-disabled.html', 'link-removed.html']) {
      expect(site.get(key), key).not.toContain('rel="canonical"')
    }
  })

  it('has exactly the site files, without partials', () => {
    expect([...site.keys()].sort()).toEqual([
      '404.html',
      'about.html',
      'about.md',
      'assets/consent.js',
      'assets/contact.js',
      'assets/copy.js',
      'assets/menu.js',
      'assets/site.css',
      'contact.html',
      'contact.md',
      'index.html',
      'index.md',
      'link-disabled.html',
      'link-removed.html',
      'privacy.html',
      'privacy.md',
      'terms.html',
      'terms.md',
    ])
  })

  it('compiles the CSS source and does not publish it', () => {
    expect(site.has('site.css')).toBe(false)
    expect(site.get('assets/site.css')).toMatch(/^\/\*! tailwindcss/)
  })

  const flat = (html: string | undefined) => (html ?? '').replace(/\s+/g, ' ')
  const pages = (files: Map<string, string>) => [...files].filter(([key]) => key.endsWith('.html'))
  const withGa = renderSite(
    SITE_DIR,
    values('example.com', { operatorName: 'Example Operator', googleAnalyticsId: 'G-TEST1234' }),
  )

  it('links every page to terms and privacy, with no placeholders left', () => {
    for (const [key, body] of [...pages(site), ...pages(withGa)]) {
      expect(body, key).toContain('href="/terms"')
      expect(body, key).toContain('href="/privacy"')
      expect(body, key).not.toContain('{{')
    }
  })

  it('has no analytics anywhere without a GA id', () => {
    for (const [key, body] of pages(site)) {
      expect(body, key).not.toContain('consent.js')
      expect(body, key).not.toContain('data-cookie-settings')
    }
    expect(site.get('privacy.html')).not.toContain('Google Analytics')
  })

  it('tags indexed pages, not error pages, and describes analytics with a GA id', () => {
    for (const [key, body] of pages(withGa)) {
      const indexed = !['404.html', 'link-disabled.html', 'link-removed.html'].includes(key)
      if (indexed) expect(body, key).toContain('data-ga-id="G-TEST1234"')
      else expect(body, key).not.toContain('consent.js')
    }
    const privacy = flat(withGa.get('privacy.html'))
    expect(privacy).toContain('Google Analytics')
    expect(privacy).toContain('_ga')
    expect(privacy).toContain('without cookies')
    expect(privacy).toContain('even if you reject')
    expect(privacy).not.toContain('only after you click Accept')
  })

  describe('consent.js', () => {
    const script = site.get('assets/consent.js') ?? ''

    it('sets every consent type to denied before loading gtag', () => {
      const defaults = script.indexOf("'default'")
      expect(defaults).toBeGreaterThan(-1)
      expect(defaults).toBeLessThan(script.indexOf('googletagmanager.com/gtag/js'))
      const call = script.slice(defaults, script.indexOf('}', defaults))
      for (const key of ['analytics_storage', 'ad_storage', 'ad_user_data', 'ad_personalization']) {
        expect(call).toMatch(new RegExp(`${key}: 'denied'`))
      }
    })

    it('only ever grants analytics storage', () => {
      const grants = script.split('\n').filter((line) => line.includes("'granted'"))
      expect(grants.length).toBeGreaterThan(0)
      for (const line of grants) {
        expect(line).toMatch(/analytics_storage: 'granted'|[!=]== 'granted'|'Accept', 'granted'/)
      }
      expect(script).not.toMatch(/ad_(storage|user_data|personalization): 'granted'/)
    })

    it('keeps the choice in localStorage and only ever writes cookies to expire them', () => {
      expect(script).toContain('localStorage')
      expect(script).toContain('data-cookie-settings')
      const writes = script.split('\n').filter((line) => /document\.cookie\s*=/.test(line))
      expect(writes.length).toBeGreaterThan(0)
      for (const line of writes) expect(line).toContain('expires=Thu, 01 Jan 1970 00:00:00 GMT')
    })

    it('clears the Google Analytics cookies when the visitor rejects', () => {
      const reject = script.slice(
        script.indexOf('function choose'),
        script.indexOf('function button'),
      )
      expect(reject).toContain('clearAnalyticsCookies()')
      expect(script).toMatch(/function clearAnalyticsCookies\(\)[\s\S]*'_ga'/)
    })
  })

  it('states the privacy and terms facts with the contact email', () => {
    const privacy = flat(site.get('privacy.html'))
    expect(privacy).toContain('No IP address')
    expect(privacy).toContain('13 months')
    expect(privacy).toContain('Example Operator')
    expect(privacy).toContain('every request')
    expect(privacy).toContain('firewall logging')
    expect(privacy).not.toContain('only the administrator')
    expect(privacy).toContain('Anyone with a Google account can sign in')
    for (const text of [
      'expires after 3 days',
      'for 90 days after that',
      'deleted within about two days after',
      'deleted after 14 days',
      'kept for 30 days',
      'deleted after 7 days',
      'restored for 7 days',
      'restored for 1 day, unless the operator deleted it.',
      'from mail.example.com',
      'Google Web Risk',
      'host and path only',
      'indefinitely',
      '35 days',
    ]) {
      expect(privacy).toContain(text)
    }
    expect(privacy).not.toContain('Not approved yet')
    expect(privacy).not.toContain('Deleting an account removes')
    expect(privacy).toContain('href="mailto:c@example.com"')
    const withForm = renderSite(
      SITE_DIR,
      values('example.com', { contactForm: { siteKey: 'key' } }),
    ).get('privacy.html')
    expect(withForm).not.toContain('mailto:')
    const terms = flat(site.get('terms.html'))
    expect(terms).toContain('phishing')
    expect(terms).toContain('as is')
  })

  it('substitutes the site name and rewrites links', () => {
    const index = site.get('index.html') ?? ''
    expect(index).toContain('example.com')
    expect(index).not.toContain('{{SITE_NAME}}')
    const notFound = site.get('404.html') ?? ''
    expect(notFound).toContain('href="/"')
    expect(notFound).toContain('/site/assets/site.css')
  })

  it('splits the wordmark into label and TLD', () => {
    const index = site.get('index.html') ?? ''
    expect(index).toContain('example<span class="text-base-content/50">.com</span>')
    expect(index).not.toContain('{{')
    const nested = renderSite(SITE_DIR, values('a.b.example.com')).get('index.html') ?? ''
    expect(nested).toContain('a.b.example<span class="text-base-content/50">.com</span>')
  })

  it('throws on a non-text file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'))
    writeFileSync(join(dir, 'x.png'), 'x')
    expect(() => renderSite(dir, values('example.com'))).toThrow('Unsupported site file type')
  })

  it('leaves binary asset directories to the typed deployments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'))
    mkdirSync(join(dir, 'assets/brand'), { recursive: true })
    writeFileSync(join(dir, 'assets/brand/a.png'), 'png')
    expect(renderSite(dir, values('example.com')).has('assets/brand/a.png')).toBe(false)
    const binary = siteBinaryFiles(dir, values('example.com'))
    expect([...binary.keys()]).toEqual(['assets/brand/a.png', 'assets/brand/site.webmanifest'])
    expect(Buffer.isBuffer(binary.get('assets/brand/a.png'))).toBe(true)
  })

  it('skips dotfiles in binary asset directories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'))
    for (const sub of ['fonts', 'brand', 'custom']) {
      mkdirSync(join(dir, 'assets', sub), { recursive: true })
      writeFileSync(join(dir, 'assets', sub, '.DS_Store'), 'junk')
      writeFileSync(join(dir, 'assets', sub, '.gitkeep'), '')
    }
    writeFileSync(join(dir, 'assets/brand/a.png'), 'png')
    const keys = [...siteBinaryFiles(dir, values('example.com')).keys()]
    expect(keys).toEqual(['assets/brand/a.png', 'assets/brand/site.webmanifest'])
  })

  describe('config placeholders', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'))
    mkdirSync(join(dir, 'partials'))
    writeFileSync(
      join(dir, 'page.html'),
      '{{SITE_NAME}} {{SITE_LABEL}} {{SITE_TLD}} {{CONTACT_EMAIL}} {{OPERATOR_NAME}} ' +
        '{{ANALYTICS_POLICY}} {{MAIL_DOMAIN}} {{INVITE_EXPIRY_DAYS}}',
    )
    writeFileSync(join(dir, 'partials', 'analytics-policy.html'), '{{OPERATOR_NAME}} uses GA')
    writeFileSync(join(dir, 'app.js'), 'console.log(1)')
    const operatorName = 'A & B <x>'

    it('fills and escapes values, with no analytics when no id is set', () => {
      const out = renderSite(dir, values('example.com', { operatorName }))
      const page = out.get('page.html') ?? ''
      expect(page).toContain('A &amp; B &lt;x&gt;')
      expect(page).toContain('c@example.com')
      expect(page).not.toContain('{{')
      expect(page).not.toContain('uses GA')
      expect(out.get('app.js')).toBe('console.log(1)')
      expect([...out.keys()].some((k) => k.startsWith('partials'))).toBe(false)
    })

    it('keeps dollar patterns in values literal', () => {
      const out = renderSite(dir, values('example.com', { operatorName: 'A$$B' }))
      expect(out.get('page.html')).toContain('A$$B')
    })

    it('escapes the mail domain and renders limits as days', () => {
      const out = renderSite(dir, values('example.com', { mailDomain: 'm<x>.example.com' }))
      expect(out.get('page.html')).toContain('m&lt;x&gt;.example.com 3 days')
    })

    it('adds the policy when an id is set', () => {
      const out = renderSite(
        dir,
        values('example.com', { operatorName, googleAnalyticsId: 'G-TEST1234' }),
      )
      const page = out.get('page.html') ?? ''
      expect(page).toContain('A &amp; B &lt;x&gt; uses GA')
      expect([...out.keys()].some((k) => k.startsWith('partials'))).toBe(false)
    })

    it('throws when an id is set but the policy partial is missing', () => {
      const bare = mkdtempSync(join(tmpdir(), 'site-'))
      writeFileSync(join(bare, 'page.html'), '{{ANALYTICS_POLICY}}')
      expect(renderSite(bare, values('example.com')).get('page.html')).toBe('')
      expect(() =>
        renderSite(bare, values('example.com', { googleAnalyticsId: 'G-TEST1234' })),
      ).toThrow('Missing partial')
    })
  })
})

describe('render pipeline', () => {
  it('throws on an unknown section', () => {
    expect(() => renderSite(pageDir('{{SECTION:nope}}'), values('example.com'))).toThrow(
      'Unknown section nope',
    )
  })

  it('throws on an unknown token', () => {
    expect(() => renderSite(pageDir('<p>{{NOPE}}</p>'), values('example.com'))).toThrow(
      'Unfilled placeholder {{NOPE}} in page.html',
    )
    expect(() =>
      renderSite(pageDir('<p>{{ICON:no-such-icon}}</p>'), values('example.com')),
    ).toThrow('Unknown icon: no-such-icon')
    expect(() => renderSite(pageDir('<p>{{SITE_NAME</p>'), values('example.com'))).toThrow(
      'Unfilled placeholder {{ in page.html',
    )
  })

  it('fails on a placeholder left in a section, never expanding it', () => {
    expect(() =>
      renderSite(
        pageDir('<p>{{SECTION:operator-name}}</p>'),
        values('example.com', { operatorName: '{{YEAR}}' }),
      ),
    ).toThrow('Unfilled placeholder {{YEAR}} in page.html')
  })

  it('lists a heading whose id is not its first attribute', () => {
    const page = renderSite(
      pageDir('{{TOC}}<h2 class="x" id="a">A</h2>'),
      values('example.com'),
    ).get('page.html')
    expect(page).toBe('<li><a href="#a">A</a></li><h2 class="x" id="a">A</h2>')
  })

  it('opens external links in a new tab and fills icons', () => {
    const page =
      renderSite(
        pageDir('<a href="https://github.com/x">GitHub</a> {{ICON:check}}'),
        values('example.com'),
      ).get('page.html') ?? ''
    expect(page).toContain('target="_blank"')
    expect(page).toContain('<svg')
    expect(page).not.toContain('{{')
  })

  it('defaults the source URL to the upstream repository and takes the content file value', () => {
    expect(DEFAULT_SOURCE_URL).toBe(expectedSourceUrl)
    const dir = pageDir('{{SOURCE_URL}}|{{DEPLOY_GUIDE_URL}}|{{APP_URL}}|{{YEAR}}')
    expect(renderSite(dir, values('example.com')).get('page.html')).toBe(
      `${expectedSourceUrl}|${expectedSourceUrl}/blob/main/docs/deploy/README.md|https://app.example.com/|2026`,
    )
    const site: LoadedSite = { ...NEUTRAL_SITE, content: { sourceUrl: 'https://example.org/src' } }
    expect(renderSite(dir, values('example.com', { site })).get('page.html')).toContain(
      'https://example.org/src|https://example.org/src/blob/main/docs/deploy/README.md',
    )
  })

  it('renders the contact message days', () => {
    const out = renderSite(pageDir('{{CONTACT_MESSAGE_DAYS}}'), values('example.com'))
    expect(out.get('page.html')).toBe('90 days')
  })
})

describe('siteBinaryFiles', () => {
  const files = siteBinaryFiles(SITE_DIR, values('example.com', { site: imageSite }))

  it('adds content file images under assets/custom', () => {
    expect(files.get('assets/custom/me.png')?.toString()).toBe('png')
  })

  it('adds a web manifest with the three icons', () => {
    const manifest = JSON.parse(files.get('assets/brand/site.webmanifest')?.toString() ?? '') as {
      name: string
      short_name: string
      display: string
      icons: { src: string; sizes: string; purpose?: string }[]
    }
    expect(manifest.name).toBe('example.com')
    expect(manifest.short_name).toBe('example')
    expect(manifest.display).toBe('browser')
    expect(manifest.icons).toHaveLength(3)
    expect(manifest.icons.map((i) => i.src)).toEqual([
      '/site/assets/brand/icon-192.png',
      '/site/assets/brand/icon-512.png',
      '/site/assets/brand/icon-maskable-512.png',
    ])
    expect(manifest.icons[2]?.purpose).toBe('maskable')
  })
})

describe('siteValuesFromConfig', () => {
  const config = loadConfig('test/fixtures/deploy.json')
  const recaptcha = {
    projectId: 'example-project',
    siteKey: 'abcdefghijklmnopqrstuvwxyz',
    minScore: 0.5,
    wafRule: true,
  }

  it('derives hosts and the mail domain from config', () => {
    const v = siteValuesFromConfig(config, NEUTRAL_SITE, 2026)
    expect(v.appHost).toBe(`app.${config.domain}`)
    expect(v.mailDomain).toBe(`${config.mailSubdomain}.${config.domain}`)
    expect(v.year).toBe(2026)
  })

  it('omits the contact form without recaptcha or when the form is not published', () => {
    const bare = { ...config, recaptcha: undefined }
    expect(siteValuesFromConfig(bare, NEUTRAL_SITE, 2026).contactForm).toBeUndefined()
    const staged = { ...config, recaptcha: { ...recaptcha, publishForm: false } }
    expect(siteValuesFromConfig(staged, NEUTRAL_SITE, 2026).contactForm).toBeUndefined()
  })

  it('sets the contact form site key when the form is published', () => {
    const live = { ...config, recaptcha: { ...recaptcha, publishForm: true } }
    expect(siteValuesFromConfig(live, NEUTRAL_SITE, 2026).contactForm).toEqual({
      siteKey: recaptcha.siteKey,
    })
  })
})

describe('SiteBucket', () => {
  const stack = new cdk.Stack(testApp(), 'Test')
  new SiteBucket(stack, 'Site')
  const template = Template.fromStack(stack)

  it('is a private bucket that requires TLS', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1)
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    })
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    })
  })
})
