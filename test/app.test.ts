import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import { buildApp } from '../lib/app.js'
import { testApp } from './helpers/app.js'

const { edge, main } = buildApp(loadConfig('test/fixtures/deploy.json'), testApp())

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

  it('tags the edge certificate', () => {
    Template.fromStack(edge).hasResourceProperties('AWS::CertificateManager::Certificate', {
      Tags: Match.arrayWith([
        { Key: 'project', Value: 'aws-shortlinks-analytics' },
        { Key: 'site', Value: 'example.com' },
      ]),
    })
  })
})
