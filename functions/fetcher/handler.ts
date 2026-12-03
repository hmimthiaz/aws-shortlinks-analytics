import { fetcherInputSchema, type FetcherOutput } from '../../src/check/fetcher-contract.js'
import { follow, liveFollowDeps, type FollowDeps } from './follow.js'

export function createFetcherHandler(deps: FollowDeps) {
  return async (event: unknown): Promise<FetcherOutput> => {
    const parsed = fetcherInputSchema.safeParse(event)
    if (!parsed.success) throw new Error('Invalid fetcher input')
    return follow(parsed.data, deps)
  }
}

export const handler = createFetcherHandler(liveFollowDeps())
