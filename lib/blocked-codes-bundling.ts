import type * as lambdaNode from 'aws-cdk-lib/aws-lambda-nodejs'

export function blockedCodesHooks(file: string): lambdaNode.ICommandHooks {
  if (file.includes("'")) throw new Error(`Blocked codes file path has a quote: ${file}`)
  return {
    beforeBundling: () => [],
    beforeInstall: () => [],
    afterBundling: (_inputDir, outputDir) => {
      if (outputDir.includes("'"))
        throw new Error(`Bundle output directory has a quote: ${outputDir}`)
      return [`cp '${file}' '${outputDir}/blocked-codes.json'`]
    },
  }
}
