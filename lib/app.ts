import * as cdk from 'aws-cdk-lib'
import type { DeployConfig } from '../config/schema.js'
import { AppStack } from './app-stack.js'
import { EdgeStack } from './edge-stack.js'
import { siteNames } from './naming.js'

export interface ShortlinksApp {
  app: cdk.App
  edge: EdgeStack
  main: AppStack
}

export function buildApp(config: DeployConfig, app: cdk.App = new cdk.App()): ShortlinksApp {
  const names = siteNames(config.domain)
  const edge = new EdgeStack(app, 'Edge', {
    stackName: names.edgeStack,
    env: { account: config.expectedAccountId, region: 'us-east-1' },
    config,
  })
  const main = new AppStack(app, 'App', {
    stackName: names.appStack,
    env: { account: config.expectedAccountId, region: config.region },
    config,
    certificate: edge.certificate,
    webAclArn: edge.webAclArn,
  })
  cdk.Tags.of(app).add('project', 'aws-shortlinks-analytics')
  cdk.Tags.of(app).add('site', config.domain)
  return { app, edge, main }
}
