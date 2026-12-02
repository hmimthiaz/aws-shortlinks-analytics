import { readFileSync } from 'node:fs'
import * as cdk from 'aws-cdk-lib'

export function testApp(): cdk.App {
  return new cdk.App({
    context: (JSON.parse(readFileSync('cdk.json', 'utf8')) as { context: Record<string, unknown> })
      .context,
  })
}
