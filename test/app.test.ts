import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { buildApp } from '../lib/app.js'
import { testApp } from './helpers/app.js'

const { app, edge, main, logs, appSite } = buildApp(
  loadConfig('test/fixtures/deploy.json'),
  testApp(),
)

describe('buildApp', () => {
  it('places stacks in the right regions and account', () => {
    expect(edge.region).toBe('us-east-1')
    expect(main.region).toBe('eu-west-1')
    expect(edge.account).toBe('111111111111')
    expect(main.account).toBe('111111111111')
  })

  it('names stacks from the domain', () => {
    expect(edge.stackName).toBe('shortlinks-example-com-edge')
    expect(main.stackName).toBe('shortlinks-example-com-app')
  })

  it('names stacks and resources from stackSlug but keeps hostnames on the domain', () => {
    const built = buildApp(
      { ...loadConfig('test/fixtures/deploy.json'), stackSlug: 'my-links' },
      testApp(),
    )
    expect(built.main.stackName).toBe('shortlinks-my-links-app')
    expect(built.appSite.stackName).toBe('shortlinks-my-links-admin')
    const edgeTemplate = Template.fromStack(built.edge)
    edgeTemplate.hasResourceProperties('AWS::WAFv2::WebACL', {
      Name: 'shortlinks-my-links-redirect-acl',
    })
    edgeTemplate.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'example.com',
    })
  })

  it('tags the edge certificate', () => {
    Template.fromStack(edge).hasResourceProperties('AWS::CertificateManager::Certificate', {
      Tags: Match.arrayWith([
        { Key: 'project', Value: 'aws-shortlinks-analytics' },
        { Key: 'site', Value: 'example.com' },
      ]),
    })
  })

  it('places the logs stack in us-east-1 and orders it after the app stack', () => {
    app.synth()
    expect(logs.region).toBe('us-east-1')
    expect(logs.account).toBe('111111111111')
    expect(logs.stackName).toBe('shortlinks-example-com-logs')
    expect(logs.dependencies).toContain(main)
  })

  it('tags the logs log group', () => {
    Template.fromStack(logs).hasResourceProperties('AWS::Logs::LogGroup', {
      Tags: Match.arrayWith([
        { Key: 'project', Value: 'aws-shortlinks-analytics' },
        { Key: 'site', Value: 'example.com' },
      ]),
    })
  })

  it('places the app site stack in the config region and orders it after the app stack', () => {
    app.synth()
    expect(appSite.stackName).toBe('shortlinks-example-com-admin')
    expect(appSite.region).toBe('eu-west-1')
    expect(appSite.dependencies).toContain(main)
  })

  it('orders the logs stack after the app site stack only when app access logs are on', () => {
    app.synth()
    expect(logs.dependencies).not.toContain(appSite)
    const pro = buildApp(
      { ...loadConfig('test/fixtures/deploy.json'), appPricingPlan: 'pro' },
      testApp(),
    )
    pro.app.synth()
    expect(pro.logs.dependencies).toContain(pro.appSite)
  })
})
