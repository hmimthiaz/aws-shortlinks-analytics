import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { McpEdgeRefs } from '../lib/mcp-edge-stack.js'
import { McpStack } from '../lib/mcp-stack.js'
import { testApp, testBlockedCodesFile } from './helpers/app.js'

const config = { ...loadConfig('test/fixtures/deploy.json'), mcpEnabled: true }

const direct: McpEdgeRefs = {
  kind: 'direct',
  certificateArn:
    'arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000000',
  webAclArn:
    'arn:aws:wafv2:us-east-1:111111111111:global/webacl/x/00000000-0000-0000-0000-000000000000',
}

function build(edge: McpEdgeRefs): Template {
  const stack = new McpStack(testApp(), 'Mcp', {
    config,
    edge,
    blockedCodesFile: testBlockedCodesFile(),
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  return Template.fromStack(stack)
}

describe('McpStack', () => {
  const template = build(direct)

  it('alarms on invocations per five minutes to the alerts topic', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'shortlinks-example-com-mcp-invocations',
      Threshold: 3000,
      Period: 300,
      Statistic: 'Sum',
    })
    const alarms = Object.values(template.findResources('AWS::CloudWatch::Alarm')) as {
      Properties: { AlarmActions: unknown[] }
    }[]
    const actions = alarms[0]?.Properties.AlarmActions ?? []
    expect(actions).toHaveLength(1)
    expect(JSON.stringify(actions[0])).toMatch(/:shortlinks-example-com-alerts"/)
  })

  it('outputs the distribution id', () => {
    expect(template.toJSON().Outputs).toHaveProperty('McpDistributionId')
  })

  it('tags the Lambda function as mcp', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'shortlinks-example-com-mcp',
      Tags: Match.arrayWith([{ Key: 'component', Value: 'mcp' }]),
    })
  })

  it('reads the edge values through SSM parameters when edge is parameters', () => {
    const t = build({ kind: 'parameters' })
    const params = t.toJSON().Parameters as Record<string, { Type: string; Default: string }>
    const values = Object.entries(params).filter(
      ([, p]) =>
        p.Type === 'AWS::SSM::Parameter::Value<String>' && p.Default.includes('/mcp-edge/'),
    )
    expect(values.map(([, p]) => p.Default).sort()).toEqual([
      '/shortlinks-example-com/mcp-edge/certificate-arn',
      '/shortlinks-example-com/mcp-edge/web-acl-arn',
    ])
    const name = (suffix: string) => values.find(([, p]) => p.Default.endsWith(suffix))?.[0]
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: {
        ViewerCertificate: Match.objectLike({
          AcmCertificateArn: { Ref: name('certificate-arn') },
        }),
        WebACLId: { Ref: name('web-acl-arn') },
      },
    })
  })

  it.each<McpEdgeRefs>([direct, { kind: 'parameters' }])(
    'has no exports or imports with edge $kind',
    (edge) => {
      const json = JSON.stringify(build(edge).toJSON())
      expect(json).not.toContain('Fn::ImportValue')
      expect(json).not.toContain('"Export"')
    },
  )
})
