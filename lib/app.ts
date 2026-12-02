import * as cdk from 'aws-cdk-lib'
import type { DeployConfig } from '../config/schema.js'
import { AdminStack } from './admin-stack.js'
import { AppStack } from './app-stack.js'
import { EdgeStack } from './edge-stack.js'
import { LogsStack } from './logs-stack.js'
import { siteNames } from './naming.js'

export interface ShortlinksApp {
  app: cdk.App
  edge: EdgeStack
  main: AppStack
  logs: LogsStack
  admin: AdminStack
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
  const logs = new LogsStack(app, 'Logs', {
    stackName: names.logsStack,
    env: { account: config.expectedAccountId, region: 'us-east-1' },
    config,
    distributionId: main.cdn.distribution.distributionId,
    deliveryStreamArn: main.accessLogStream.stream.deliveryStreamArn,
  })
  const admin = new AdminStack(app, 'Admin', {
    stackName: names.adminStack,
    env: { account: config.expectedAccountId, region: config.region },
    config,
    adminCertificate: edge.adminCertificate,
    authCertificate: edge.authCertificate,
    webAclArn: edge.adminWebAclArn,
  })
  admin.addDependency(main)
  cdk.Tags.of(app).add('project', 'aws-shortlinks-analytics')
  cdk.Tags.of(app).add('site', config.domain)
  return { app, edge, main, logs, admin }
}
