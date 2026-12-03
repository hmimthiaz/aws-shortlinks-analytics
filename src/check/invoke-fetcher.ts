import { InvokeCommand, LambdaClient, type LambdaClientConfig } from '@aws-sdk/client-lambda'
import { fetcherOutputSchema, type FetcherInput, type FetcherOutput } from './fetcher-contract.js'

export type FetchUrl = (input: FetcherInput) => Promise<FetcherOutput>
export type InvokeSend = (
  command: InvokeCommand,
) => Promise<{ StatusCode?: number; FunctionError?: string; Payload?: Uint8Array }>

export class FetcherUnavailableError extends Error {
  constructor() {
    super('Fetcher unavailable')
    this.name = 'FetcherUnavailableError'
  }
}

export function fetcherClientConfig(checkBudgetMs: number): LambdaClientConfig {
  return { maxAttempts: 1, requestHandler: { requestTimeout: checkBudgetMs } }
}

export function lambdaFetcher(
  functionName: string,
  checkBudgetMs: number,
  send?: InvokeSend,
): FetchUrl {
  let sendFn = send
  function sender(): InvokeSend {
    if (sendFn === undefined) {
      const client = new LambdaClient(fetcherClientConfig(checkBudgetMs))
      sendFn = (command) => client.send(command)
    }
    return sendFn
  }

  return async (input) => {
    let functionError: string | undefined
    try {
      const out = await sender()(
        new InvokeCommand({
          FunctionName: functionName,
          InvocationType: 'RequestResponse',
          Payload: new TextEncoder().encode(JSON.stringify(input)),
        }),
      )
      functionError = out.FunctionError
      if (out.StatusCode !== 200 || functionError !== undefined || out.Payload === undefined) {
        throw new Error('invoke failed')
      }
      return fetcherOutputSchema.parse(JSON.parse(new TextDecoder().decode(out.Payload)))
    } catch {
      console.error('Fetcher failed', { functionError })
      throw new FetcherUnavailableError()
    }
  }
}
