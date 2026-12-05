import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { buildApp } from '../lib/app.js'
import { invalidationPaths, skillName } from '../src/shared/site-pages.js'
import { TEST_BLOCKED_CODES, testApp } from './helpers/app.js'

const CACHING_OPTIMIZED = '658327ea-f89d-4fab-a63d-7e88639e58f6'
const ALL_VIEWER_EXCEPT_HOST_HEADER = 'b689b0a8-53d0-40ab-baf2-68738e2966ac'
const SECURITY_HEADERS = '67f7725c-6f97-4210-82d7-5512b31e9d03'

const { main } = buildApp(loadConfig('test/fixtures/deploy.json'), TEST_BLOCKED_CODES, testApp())
const template = Template.fromStack(main)

interface Behavior {
  PathPattern?: string
  CachePolicyId: string
  OriginRequestPolicyId?: string
  ResponseHeadersPolicyId?: string
  FunctionAssociations: { EventType: string; FunctionARN: unknown }[]
}

interface DistributionConfig {
  Aliases: string[]
  DefaultRootObject?: string
  CustomErrorResponses?: unknown[]
  HttpVersion: string
  IPV6Enabled: boolean
  ViewerCertificate: { MinimumProtocolVersion: string }
  WebACLId?: unknown
  DefaultCacheBehavior: Behavior
  CacheBehaviors: Behavior[]
}

function distributionConfig(): DistributionConfig {
  const dists = template.findResources('AWS::CloudFront::Distribution') as Record<
    string,
    { Properties: { DistributionConfig: DistributionConfig } }
  >
  const entries = Object.values(dists)
  expect(entries).toHaveLength(1)
  return (entries[0] as { Properties: { DistributionConfig: DistributionConfig } }).Properties
    .DistributionConfig
}

function functionLogicalId(name: string): string {
  const fns = template.findResources('AWS::CloudFront::Function', {
    Properties: { Name: name },
  }) as Record<string, unknown>
  const ids = Object.keys(fns)
  expect(ids).toHaveLength(1)
  return ids[0] as string
}

function loadSiteIndex(): (event: unknown) => { uri: string } {
  const source = readFileSync(join(__dirname, '../lib/cloudfront-functions/site-index.js'), 'utf8')
  return runInNewContext(source + '\nhandler', {}) as (event: unknown) => { uri: string }
}

describe('RedirectDistribution', () => {
  it('configures the distribution viewer settings', () => {
    const config = distributionConfig()
    expect(config.Aliases).toEqual(['example.com', 'www.example.com'])
    expect(config.DefaultRootObject).toBeUndefined()
    expect(config.HttpVersion).toBe('http2and3')
    expect(config.IPV6Enabled).toBe(true)
    expect(config.ViewerCertificate.MinimumProtocolVersion).toBe('TLSv1.2_2021')
    expect(config.WebACLId).toBeDefined()
  })

  it('routes the default behavior to the redirect function with the referrer function', () => {
    const behavior = distributionConfig().DefaultCacheBehavior
    expect(behavior.CachePolicyId).toBe(CACHING_OPTIMIZED)
    expect(behavior.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST_HEADER)
    expect(behavior.ResponseHeadersPolicyId).toBe(SECURITY_HEADERS)
    expect(behavior.FunctionAssociations.map((f) => f.EventType)).toEqual([
      'viewer-request',
      'viewer-response',
    ])
    expect(JSON.stringify(behavior.FunctionAssociations[0]?.FunctionARN)).toContain(
      functionLogicalId('shortlinks-example-com-referrer-host'),
    )
    expect(JSON.stringify(behavior.FunctionAssociations[1]?.FunctionARN)).toContain(
      functionLogicalId('shortlinks-example-com-utm-tags'),
    )
  })

  it('adds no UTM function when passing tags is off', () => {
    const off = buildApp(
      { ...loadConfig('test/fixtures/deploy.json'), passUtmTags: false },
      TEST_BLOCKED_CODES,
      testApp(),
    )
    const offTemplate = Template.fromStack(off.main)
    const dist = Object.values(
      offTemplate.findResources('AWS::CloudFront::Distribution') as Record<
        string,
        { Properties: { DistributionConfig: DistributionConfig } }
      >,
    )[0]
    expect(
      dist?.Properties.DistributionConfig.DefaultCacheBehavior.FunctionAssociations,
    ).toHaveLength(1)
    expect(
      Object.keys(
        offTemplate.findResources('AWS::CloudFront::Function', {
          Properties: { Name: 'shortlinks-example-com-utm-tags' },
        }),
      ),
    ).toHaveLength(0)
  })

  it('has exactly one extra behavior for the site with the site-index function', () => {
    const behaviors = distributionConfig().CacheBehaviors
    expect(behaviors).toHaveLength(1)
    const site = behaviors[0] as Behavior
    expect(site.PathPattern).toBe('/site/*')
    expect(site.CachePolicyId).toBe(CACHING_OPTIMIZED)
    expect(site.OriginRequestPolicyId).toBeUndefined()
    expect(site.ResponseHeadersPolicyId).toBe(SECURITY_HEADERS)
    expect(site.FunctionAssociations).toHaveLength(1)
    expect(JSON.stringify(site.FunctionAssociations[0]?.FunctionARN)).toContain(
      functionLogicalId('shortlinks-example-com-site-index'),
    )
  })

  it('uses origin access control for the lambda and s3 origins', () => {
    const oacs = template.findResources('AWS::CloudFront::OriginAccessControl') as Record<
      string,
      { Properties: { OriginAccessControlConfig: { OriginAccessControlOriginType: string } } }
    >
    const types = Object.values(oacs)
      .map((o) => o.Properties.OriginAccessControlConfig.OriginAccessControlOriginType)
      .sort()
    expect(types).toEqual(['lambda', 's3'])
  })

  it('lets CloudFront invoke the function URL', () => {
    const perms = template.findResources('AWS::Lambda::Permission', {
      Properties: { Principal: 'cloudfront.amazonaws.com' },
    }) as Record<string, { Properties: { Action: string } }>
    const actions = Object.values(perms)
      .map((p) => p.Properties.Action)
      .sort()
    expect(actions).toEqual(['lambda:InvokeFunction', 'lambda:InvokeFunctionUrl'])
  })

  it('defines both CloudFront functions on runtime 2.0', () => {
    for (const name of [
      'shortlinks-example-com-referrer-host',
      'shortlinks-example-com-site-index',
    ]) {
      template.hasResourceProperties('AWS::CloudFront::Function', {
        Name: name,
        FunctionConfig: Match.objectLike({ Runtime: 'cloudfront-js-2.0' }),
      })
    }
  })

  it('generates the referrer function with the Markdown page map', () => {
    const fns = template.findResources('AWS::CloudFront::Function', {
      Properties: { Name: 'shortlinks-example-com-referrer-host' },
    }) as Record<string, { Properties: { FunctionCode: string } }>
    const code = Object.values(fns)[0]?.Properties.FunctionCode ?? ''
    expect(code).toContain('"/about":"/about.md"')
    expect(code).not.toContain('var MARKDOWN_PATHS = {}')
  })

  it('keys the page cache on the URI only, so HTML and Markdown stay apart', () => {
    // CachingOptimized keys on the URI with no headers, so no Accept: /about and /about.md are two entries.
    expect(distributionConfig().DefaultCacheBehavior.CachePolicyId).toBe(CACHING_OPTIMIZED)
    expect(invalidationPaths({ domain: 'example.com' })).toEqual(
      expect.arrayContaining(['/about', '/about.md', '/mcp', '/mcp.md']),
    )
  })

  it('serves the site 404 page for missing site files', () => {
    expect(distributionConfig().CustomErrorResponses).toEqual([
      {
        ErrorCode: 403,
        ResponseCode: 404,
        ResponsePagePath: '/site/404.html',
        ErrorCachingMinTTL: 60,
      },
    ])
  })

  it('uploads the text site under site/ and invalidates every public path', () => {
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DestinationBucketKeyPrefix: 'site/',
      Exclude: ['assets/fonts/*', 'assets/brand/*', 'assets/custom/*'],
      DistributionPaths: invalidationPaths({ domain: 'example.com' }),
      SystemMetadata: { 'cache-control': 'public, max-age=300' },
    })
  })

  it('uploads binary assets per content type and invalidates them', () => {
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DestinationBucketKeyPrefix: 'site/',
      Include: ['assets/fonts/*.png', 'assets/brand/*.png', 'assets/custom/*.png'],
      DistributionPaths: ['/site/assets/*'],
      SystemMetadata: { 'content-type': 'image/png', 'cache-control': 'public, max-age=604800' },
    })
  })

  it('uploads png, ico and svg brand files with their own content types', () => {
    for (const [ext, contentType] of [
      ['png', 'image/png'],
      ['ico', 'image/x-icon'],
      ['svg', 'image/svg+xml'],
    ] as const) {
      template.hasResourceProperties('Custom::CDKBucketDeployment', {
        DestinationBucketKeyPrefix: 'site/',
        Include: [`assets/fonts/*.${ext}`, `assets/brand/*.${ext}`, `assets/custom/*.${ext}`],
        SystemMetadata: { 'content-type': contentType },
      })
    }
  })

  it('uploads the Inter woff2 and the OFL licence with their own content types', () => {
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DestinationBucketKeyPrefix: 'site/',
      Include: ['assets/fonts/*.woff2', 'assets/brand/*.woff2', 'assets/custom/*.woff2'],
      SystemMetadata: { 'content-type': 'font/woff2' },
    })
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DestinationBucketKeyPrefix: 'site/',
      Include: ['assets/fonts/*.txt', 'assets/brand/*.txt', 'assets/custom/*.txt'],
      SystemMetadata: { 'content-type': 'text/plain; charset=utf-8' },
    })
  })

  it('keeps the site deployment logs for one month', () => {
    const fns = template.findResources('AWS::Lambda::Function', {
      Properties: { LoggingConfig: Match.anyValue() },
    }) as Record<string, { Properties: { LoggingConfig: { LogGroup: { Ref: string } } } }>
    const logGroupIds = Object.values(fns).map((f) => f.Properties.LoggingConfig.LogGroup.Ref)
    const groups = template.findResources('AWS::Logs::LogGroup', {
      Properties: { RetentionInDays: 30 },
      DeletionPolicy: 'Delete',
    })
    expect(logGroupIds.some((id) => id in groups)).toBe(true)
  })

  it('creates apex A and AAAA alias records', () => {
    for (const type of ['A', 'AAAA']) {
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: type,
        Name: 'example.com.',
        HostedZoneId: 'ZEXAMPLE0000000000000',
      })
    }
  })

  it('uses only managed cache, origin request and response headers policies', () => {
    const cache = template.findResources('AWS::CloudFront::CachePolicy') as Record<string, unknown>
    const origin = template.findResources('AWS::CloudFront::OriginRequestPolicy') as Record<
      string,
      unknown
    >
    const headers = template.findResources('AWS::CloudFront::ResponseHeadersPolicy') as Record<
      string,
      unknown
    >
    expect(Object.keys(cache)).toHaveLength(0)
    expect(Object.keys(origin)).toHaveLength(0)
    expect(Object.keys(headers)).toHaveLength(0)
  })
})

describe('site images', () => {
  const withImage: LoadedSite = {
    content: {},
    images: new Map([
      [
        'me.png',
        {
          name: 'me.png',
          bytes: Buffer.from('png'),
          width: 1,
          height: 1,
          contentType: 'image/png',
        },
      ],
    ]),
  }
  const pngDeployment = (site: LoadedSite) => {
    const { main: stack } = buildApp(
      loadConfig('test/fixtures/deploy.json'),
      TEST_BLOCKED_CODES,
      testApp(),
      site,
    )
    const found = Template.fromStack(stack).findResources('Custom::CDKBucketDeployment') as Record<
      string,
      { Properties: { Prune?: boolean } }
    >
    return Object.entries(found).filter(([id]) => id.includes('SiteBinaryPng'))
  }

  it('keeps the same png deployment, never pruning, when the last image is removed', () => {
    const before = pngDeployment(withImage)
    const after = pngDeployment(NEUTRAL_SITE)
    expect(before).toHaveLength(1)
    expect(after.map(([id]) => id)).toEqual(before.map(([id]) => id))
    for (const [, resource] of [...before, ...after]) expect(resource.Properties.Prune).toBe(false)
  })
})

describe('www redirect', () => {
  it('points www at the distribution for IPv4 and IPv6', () => {
    for (const Type of ['A', 'AAAA']) {
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Name: 'www.example.com.',
        Type,
        AliasTarget: Match.objectLike({ DNSName: Match.anyValue() }),
      })
    }
  })

  it('adds no www alias or records when the redirect is off', () => {
    const off = buildApp(
      { ...loadConfig('test/fixtures/deploy.json'), redirectWww: false },
      TEST_BLOCKED_CODES,
      testApp(),
    )
    const offTemplate = Template.fromStack(off.main)
    const dist = Object.values(
      offTemplate.findResources('AWS::CloudFront::Distribution') as Record<
        string,
        { Properties: { DistributionConfig: DistributionConfig } }
      >,
    )[0]
    expect(dist?.Properties.DistributionConfig.Aliases).toEqual(['example.com'])
    expect(
      Object.keys(
        offTemplate.findResources('AWS::Route53::RecordSet', {
          Properties: { Name: 'www.example.com.' },
        }),
      ),
    ).toHaveLength(0)
  })
})

describe('site-index function', () => {
  it('appends index.html to directory paths', () => {
    expect(loadSiteIndex()({ request: { uri: '/site/', headers: {} } }).uri).toBe(
      '/site/index.html',
    )
  })

  it('leaves file paths unchanged', () => {
    expect(loadSiteIndex()({ request: { uri: '/site/assets/site.css', headers: {} } }).uri).toBe(
      '/site/assets/site.css',
    )
  })
})

describe('site cache invalidation across MCP states', () => {
  function siteFilesPaths(mcpPublished: boolean): string[] {
    const config = {
      ...loadConfig('test/fixtures/deploy.json'),
      mcpEnabled: true,
      mcpPublished,
    }
    const deployments = Template.fromStack(
      buildApp(config, TEST_BLOCKED_CODES, testApp()).main,
    ).findResources('Custom::CDKBucketDeployment', {
      Properties: { DestinationBucketKeyPrefix: 'site/', Exclude: Match.anyValue() },
    }) as Record<string, { Properties: { DistributionPaths?: string[] } }>
    const entries = Object.values(deployments).filter(
      (d) => d.Properties.DistributionPaths?.includes('/robots.txt') === true,
    )
    expect(entries).toHaveLength(1)
    return entries[0]?.Properties.DistributionPaths ?? []
  }

  it('still invalidates /mcp and every discovery path after unpublishing', () => {
    const published = siteFilesPaths(true)
    const unpublished = siteFilesPaths(false)
    expect(unpublished).toEqual(
      expect.arrayContaining([
        '/mcp',
        '/mcp.md',
        '/.well-known/api-catalog',
        '/.well-known/mcp/server-card.json',
        '/.well-known/agent-skills/index.json',
        `/.well-known/agent-skills/${skillName('example.com')}/SKILL.md`,
      ]),
    )
    expect(unpublished).toEqual(published)
  })
})
