import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { SITE_DIR, SiteBucket, renderSite, type SiteValues } from '../lib/site-bucket.js'
import { testApp } from './helpers/app.js'

const values = (domain: string, more: Partial<SiteValues> = {}): SiteValues => ({
  domain,
  contactEmail: 'c@example.com',
  operatorName: 'Example Operator',
  ...more,
})

describe('renderSite', () => {
  const site = renderSite(SITE_DIR, values('example.com'))

  it('has exactly the six site files', () => {
    expect([...site.keys()].sort()).toEqual([
      '404.html',
      'assets/favicon.svg',
      'assets/site.css',
      'index.html',
      'link-disabled.html',
      'link-removed.html',
    ])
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
    expect(index).toContain('example<span>.com</span>')
    expect(index).not.toContain('{{')
    const nested = renderSite(SITE_DIR, values('a.b.example.com')).get('index.html') ?? ''
    expect(nested).toContain('a.b.example<span>.com</span>')
  })

  it('throws on a non-text file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'))
    writeFileSync(join(dir, 'x.png'), 'x')
    expect(() => renderSite(dir, values('example.com'))).toThrow('Unsupported site file type')
  })

  describe('config placeholders', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'))
    mkdirSync(join(dir, 'partials'))
    writeFileSync(
      join(dir, 'page.html'),
      '{{SITE_NAME}} {{SITE_LABEL}} {{SITE_TLD}} {{CONTACT_EMAIL}} {{OPERATOR_NAME}} ' +
        '{{ANALYTICS}} {{COOKIE_SETTINGS}} {{ANALYTICS_POLICY}}',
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
      expect(page).not.toContain('consent.js')
      expect(page).not.toContain('data-cookie-settings')
      expect(page).not.toContain('uses GA')
      expect(out.get('app.js')).toBe('console.log(1)')
      expect([...out.keys()].some((k) => k.startsWith('partials'))).toBe(false)
    })

    it('adds the tag, the settings button and the policy when an id is set', () => {
      const out = renderSite(
        dir,
        values('example.com', { operatorName, googleAnalyticsId: 'G-TEST1234' }),
      )
      const page = out.get('page.html') ?? ''
      expect(page).toContain(
        '<script src="/site/assets/consent.js" data-ga-id="G-TEST1234" defer></script>',
      )
      expect(page).toContain('data-cookie-settings')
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
