// AWS SDK errors carry their error code as the name; messages can echo request values.
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown'
}
