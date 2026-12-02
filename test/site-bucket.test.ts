import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { SITE_DIR, SiteBucket, renderSite } from '../lib/site-bucket.js'
import { testApp } from './helpers/app.js'

describe('renderSite', () => {
  const site = renderSite(SITE_DIR, 'example.com')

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
    const nested = renderSite(SITE_DIR, 'a.b.example.com').get('index.html') ?? ''
    expect(nested).toContain('a.b.example<span>.com</span>')
  })

  it('throws on a non-text file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-'))
    writeFileSync(join(dir, 'x.png'), 'x')
    expect(() => renderSite(dir, 'example.com')).toThrow('Unsupported site file type')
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
