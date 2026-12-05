# Privacy

What a deployment stores about visitors and members, for how long, and what it never stores. The public privacy page on the site carries the same facts, filled from your [site content](site-content.md).

## Visitors

- No visitor IP address is stored in the click logs.
- Each request to the redirect domain keeps the time, path, response status, country, referrer host and user agent.
- Each record also keeps a CloudFront request id, the request method, the cache result and the cache behaviour path.
- Only the referrer's host is kept, never the full referring address.
- The query string, cookies and port are never logged.
- Short-link redirects set no cookies.
- With `appPricingPlan` other than `free`, app access logs keep the same fields for 1 month, with no IP address.
- UTM tags in the query string may be passed on to the destination and are not stored. See [click analytics](click-analytics.md#utm-tags).
- Daily click totals per link are kept while the link exists.

## Retention

| Data | Kept |
| --- | --- |
| Raw click logs (S3) | 396 days, about 13 months. The bucket survives stack deletion. |
| Click log group (CloudWatch) | 1 day |
| Athena query results | 7 days |
| Daily click totals | While the link exists |
| Database backups | 35 days |
| Contact messages | `contactMessageDays` (default 90) |
| Other application log groups | 1 month |

- Deleted data leaves the backups within 35 days.
- Limits such as `contactMessageDays` are set under `limits` in `deploy.json`. See [configuration](configuration.md#limits).

## Members and sign-in

| Data | Kept until |
| --- | --- |
| Email, Google account ID, Google name, profile picture address | The account is deleted for good |
| Sign-in with no membership, invite or request | `strangerCleanupDays` (default 7) |
| Invite email address | The invite is accepted or expires (`inviteExpiryDays`, default 3) |
| Keyed hash of an expired invite address | `inviteMemoryDays` (default 90), plus about 2 days |
| Undecided request to join | `pendingRequestDays` (default 14) |
| Rejected request | `rejectionCooldownDays` (default 30) |
| Deleted link, restorable | `deletedLinkRecoveryDays` (default 7) |
| Deleted account, restorable | `deletedAccountRecoveryDays` (default 7) |

- The profile picture itself is never copied. The browser loads it from Google.
- While a person is a member, a keyed hash of their email is kept so nobody sends them a needless invite.
- After a link is deleted for good, only its short code, status and dates are kept, so the code is never reused.
- A blocked account keeps its Google account ID and normalised email address with no end date.

## Connected apps

With the MCP connector on, these are kept. See [MCP connector](mcp.md).

| Data | Kept until |
| --- | --- |
| Connection: hashed tokens, app name and domain, connected and last-used times | The member disconnects, the account is blocked or deleted, the refresh token expires (30 days after last use), or the first daily cleanup after the connector is turned off |
| Connection slot pointer (no app data) | Until the account is deleted |
| Call counters | Up to 2 days past their day |
| Sign-in waiting for approval | 10 minutes |
| App registration | 30 days after last use |
| Copy of an app's metadata document | 24 hours |

- Tokens are stored only as hashes. No IP address is stored.

## Link checks

- Link destinations are sent to Google Web Risk when a link is created or edited and when it is re-checked.
- Redirect chains are stored as host and path only, never query strings.
- The destination itself is stored in full, as a normalised URL.
- See [link safety](link-safety.md).

## Abuse investigation

- During an attack, WAF logging can be turned on for a short time.
- Those logs include IP addresses, and are used only to stop the attack.
- See [operations](operations.md).

## Who sees what

| Person | Sees |
| --- | --- |
| Member | Their own links, invites and click totals |
| Operator | Who invited whom, in the app |
| Anyone with AWS access to the account | Raw click logs and the databases |

## Contact form

- A message keeps the topic, name, email, message text and, for a harmful-link or offensive-or-fake-name report, the short link.
- No IP address or browser details are kept with it. The reCAPTCHA score is stored as a number.
- With `emailsEnabled` on, each new message is also emailed to `contactEmail`. That copy stays in that mailbox.
- The contact page sends the visitor's IP address and browser data to Google reCAPTCHA Enterprise.
- See [email](email.md) and [website](website.md).
