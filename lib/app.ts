import * as cdk from 'aws-cdk-lib'
import { writeBlockedCodesFile } from '../config/blocked-codes-load.js'
import type { DeployConfig } from '../config/schema.js'
import { NEUTRAL_SITE, type LoadedSite } from '../config/site-load.js'
import { AppSiteStack } from './app-site-stack.js'
import { AppStack } from './app-stack.js'
import { EdgeStack } from './edge-stack.js'
import { LogsStack } from './logs-stack.js'
import { McpEdgeStack } from './mcp-edge-stack.js'
import { McpStack } from './mcp-stack.js'
import { siteNames } from './naming.js'

export interface ShortlinksApp {
  app: cdk.App
  edge: EdgeStack
  main: AppStack
  logs: LogsStack
  appSite: AppSiteStack
  mcpEdge?: McpEdgeStack
  mcp?: McpStack
}

export function buildApp(
  config: DeployConfig,
  blockedCodes: readonly string[],
  app: cdk.App = new cdk.App(),
  site: LoadedSite = NEUTRAL_SITE,
): ShortlinksApp {
  const names = siteNames(config.stackSlug)
  const blockedCodesFile = writeBlockedCodesFile(blockedCodes)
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
    site,
  })
  let mcpEdge: McpEdgeStack | undefined
  let mcp: McpStack | undefined
  if (config.mcpEnabled) {
    mcpEdge = new McpEdgeStack(app, 'McpEdge', {
      stackName: names.mcpEdgeStack,
      env: { account: config.expectedAccountId, region: 'us-east-1' },
      config,
    })
    mcp = new McpStack(app, 'Mcp', {
      stackName: names.mcpStack,
      env: { account: config.expectedAccountId, region: config.region },
      config,
      edge: mcpEdge.edgeRefs(),
      blockedCodesFile,
    })
    mcp.addDependency(mcpEdge)
    mcp.addDependency(main)
  }
  const appSite = new AppSiteStack(app, 'Admin', {
    stackName: names.appSiteStack,
    env: { account: config.expectedAccountId, region: config.region },
    config,
    appCertificate: edge.appCertificate,
    authCertificate: edge.authCertificate,
    webAclArn: edge.appWebAclArn,
    blockedCodesFile,
  })
  appSite.addDependency(main)
  if (mcp) appSite.addDependency(mcp)
  const logs = new LogsStack(app, 'Logs', {
    stackName: names.logsStack,
    env: { account: config.expectedAccountId, region: 'us-east-1' },
    config,
    distributionId: main.cdn.distribution.distributionId,
    appDistributionId: appSite.distribution.distributionId,
    deliveryStreamArn: main.accessLogStream.stream.deliveryStreamArn,
  })
  if (mcp) logs.addDependency(mcp)
  cdk.Tags.of(app).add('project', 'aws-shortlinks-analytics')
  cdk.Tags.of(app).add('site', config.domain)
  return { app, edge, main, logs, appSite, mcpEdge, mcp }
}
