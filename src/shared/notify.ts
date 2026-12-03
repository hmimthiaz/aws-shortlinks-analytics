export type Notify = (subject: string, text: string) => Promise<void>

export const logNotify: Notify = (subject, text) => {
  console.log('Notify', { subject, text })
  return Promise.resolve()
}
