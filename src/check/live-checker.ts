import type { DocSend } from '../../functions/app/dynamo.js'
import type { Notify } from '../shared/notify.js'
import type { RuntimeSettings } from '../shared/settings.js'
import { cachedMatcher, dynamoBlocklistStore } from './blocklist.js'
import { createLinkChecker, type LinkChecker } from './check-link.js'
import { lambdaFetcher } from './invoke-fetcher.js'
import { dynamoQuota } from './quota.js'
import { createWebRisk, secretApiKey } from './web-risk.js'

export function liveLinkChecker(input: {
  settings: RuntimeSettings
  tableName: string
  send: DocSend
  fetcherFunction: string
  webRiskSecret: string
  notify: Notify
}): LinkChecker {
  const { settings, tableName, send, fetcherFunction, webRiskSecret, notify } = input
  const { limits } = settings
  const quota = dynamoQuota({
    tableName,
    send,
    limits,
    timeZone: settings.timeZone,
    now: Date.now,
    notify,
  })
  const store = dynamoBlocklistStore(tableName, send)
  return createLinkChecker({
    domain: settings.domain,
    limits,
    fetch: lambdaFetcher(fetcherFunction, limits.checkBudgetMs),
    blocklist: cachedMatcher(() => store.list(), limits.blocklistCacheSeconds, Date.now),
    webRisk: createWebRisk({
      apiKey: secretApiKey(webRiskSecret, limits.webRiskTimeoutMs),
      timeoutMs: limits.webRiskTimeoutMs,
    }),
    quota,
  })
}
