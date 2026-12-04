import type { ItemKey } from './table-keys.js'

export const PENDING_PREFIX = 'PENDING#'
export type SiteCount = 'CALLS' | 'AUTHORIZE' | 'REGISTER' | 'TOKEN'

export function pendingRequestKey(requestId: string): ItemKey {
  return { pk: `${PENDING_PREFIX}${requestId}`, sk: 'PENDING' }
}

export function clientKey(clientId: string): ItemKey {
  return { pk: `CLIENT#${clientId}`, sk: 'CLIENT' }
}

export function clientDocKey(urlHash: string): ItemKey {
  return { pk: `CLIENTDOC#${urlHash}`, sk: 'DOC' }
}

export function memberCallsKey(googleSub: string, date: string): ItemKey {
  return { pk: `MEMBER#${googleSub}`, sk: `DAY#${date}` }
}

export function siteCountKey(date: string, what: SiteCount): ItemKey {
  return { pk: `SITE#${date}`, sk: what }
}

export function grantHourKey(grantId: string, date: string, hour: string): ItemKey {
  return { pk: `GRANT#${grantId}`, sk: `HOUR#${date}T${hour}` }
}
