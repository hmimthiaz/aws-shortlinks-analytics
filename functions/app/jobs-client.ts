import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'

export type JobInput = { mode: 'preview' | 'sweep' | 'reenable'; entryId: string }
export type StartJob = (input: JobInput) => Promise<void>

type Send = (command: InvokeCommand) => Promise<{ StatusCode?: number }>

export function lambdaStartJob(functionName: string, send?: Send): StartJob {
  const client = send ? undefined : new LambdaClient({ maxAttempts: 1 })
  const run: Send = send ?? ((command) => client!.send(command))
  return async (input) => {
    const result = await run(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: 'Event',
        Payload: new TextEncoder().encode(JSON.stringify(input)),
      }),
    )
    if (result.StatusCode !== 202) throw new Error('Job not started')
  }
}
