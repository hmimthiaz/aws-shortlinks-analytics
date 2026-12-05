import type * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'

export function blockedCodesHooks(file: string): lambdaNode.ICommandHooks {
  if (file.includes("'")) throw new Error(`Blocked codes file path has a quote: ${file}`)
  return {
    beforeBundling: () => [],
    beforeInstall: () => [],
    afterBundling: (_inputDir, outputDir) => [`cp '${file}' '${outputDir}/blocked-codes.json'`],
  }
}
