import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as s3 from 'aws-cdk-lib/aws-s3'
import { describe, expect, it } from 'vitest'
import { BINARY_DIRS, CONTENT_TYPES, deployTypedFiles } from '../lib/typed-files.js'
import { testApp } from './helpers/app.js'

const IDS = ['Woff2', 'Png', 'Ico', 'Jpg', 'Jpeg', 'Webp', 'Avif', 'Svg', 'Webmanifest', 'Txt'].map(
  (suffix) => `SiteBinary${suffix}`,
)

interface DeploymentProps {
  Exclude: string[]
  Include: string[]
  Prune: boolean
  RetainOnDelete?: boolean
  SystemMetadata: Record<string, string>
}

function synth(files: ReadonlyMap<string, Buffer>, extensions?: readonly string[]) {
  const stack = new cdk.Stack(testApp(), 'Test')
  const bucket = new s3.Bucket(stack, 'Bucket')
  const logGroup = new logs.LogGroup(stack, 'Logs')
  const deployments = deployTypedFiles(stack, 'SiteBinary', {
    bucket,
    prefix: 'site/',
    files,
    extensions,
    dirs: BINARY_DIRS,
    cacheControl: 'public, max-age=604800',
    logGroup,
  })
  const template = Template.fromStack(stack)
  const resources = template.findResources('Custom::CDKBucketDeployment') as Record<
    string,
    { Properties: DeploymentProps }
  >
  const byId = new Map(
    deployments.map((d) => [
      d.node.id,
      resources[
        stack.getLogicalId(d.node.findChild('CustomResource').node.defaultChild as cdk.CfnElement)
      ]?.Properties,
    ]),
  )
  return { template, deployments, byId }
}

const files = new Map([
  ['assets/brand/a.png', Buffer.from('a')],
  ['assets/custom/b.png', Buffer.from('b')],
  ['assets/fonts/c.woff2', Buffer.from('c')],
])

describe('deployTypedFiles with chosen extensions', () => {
  it('creates deployments only for the extensions it is given', () => {
    const { deployments, template } = synth(files, ['.png', '.ico'])
    expect(deployments.map((d) => d.node.id)).toEqual(['SiteBinaryPng', 'SiteBinaryIco'])
    template.resourceCountIs('Custom::CDKBucketDeployment', 2)
  })

  it('rejects an extension without a content type', () => {
    expect(() => synth(files, ['.exe'])).toThrow('No content type for .exe')
  })
})

describe('deployTypedFiles', () => {
  const { template, deployments, byId } = synth(files)

  it('creates one deployment per content type with stable ids', () => {
    expect(deployments.map((d) => d.node.id)).toEqual(IDS)
    template.resourceCountIs('Custom::CDKBucketDeployment', Object.keys(CONTENT_TYPES).length)
  })

  it('uploads only its own type in the binary dirs with explicit metadata', () => {
    for (const [ext, contentType] of Object.entries(CONTENT_TYPES)) {
      const id = `SiteBinary${ext.charAt(1).toUpperCase()}${ext.slice(2)}`
      const props = byId.get(id)
      expect(props, id).toBeDefined()
      expect(props?.Exclude).toEqual(['*'])
      expect(props?.Include).toEqual(BINARY_DIRS.map((d) => `${d}*${ext}`))
      expect(props?.SystemMetadata).toEqual({
        'content-type': contentType,
        'cache-control': 'public, max-age=604800',
      })
      expect(props?.Prune).toBe(true)
      expect(props?.RetainOnDelete).not.toBe(false)
    }
  })

  it('shares one log group across the deployment handler', () => {
    const fns = template.findResources('AWS::Lambda::Function', {
      Properties: { LoggingConfig: Match.anyValue() },
    }) as Record<string, { Properties: { LoggingConfig: { LogGroup: { Ref: string } } } }>
    const groups = new Set(Object.values(fns).map((f) => f.Properties.LoggingConfig.LogGroup.Ref))
    expect(groups.size).toBe(1)
    template.resourceCountIs('AWS::Logs::LogGroup', 1)
  })

  it('throws on an extension without a content type', () => {
    expect(() => synth(new Map([['assets/custom/x.exe', Buffer.from('x')]]))).toThrow(
      'No content type for assets/custom/x.exe',
    )
  })

  it('keeps every deployment when the last file of a type is removed', () => {
    const empty = synth(new Map())
    expect(empty.deployments.map((d) => d.node.id)).toEqual(IDS)
    expect(empty.byId.get('SiteBinaryPng')?.Prune).toBe(true)
    const logicalIds = (t: Template) =>
      Object.keys(t.findResources('Custom::CDKBucketDeployment')).sort()
    expect(logicalIds(empty.template)).toEqual(logicalIds(template))
  })
})
