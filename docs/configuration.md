# Configuration

Every setting in `config/deploy.json`, grouped, with its default, allowed values, and whether it can change after the first deploy.

- The file is checked against `config/schema.ts` before every deploy. Unknown keys are refused.
- A setting with a default can be left out. "Required" means there is no default.
- First-time setup order is in [Step 7: Fill in deploy.json](deploy/07-deploy-json.md).

## Change later?

| Value | Meaning |
| --- | --- |
| Yes | Edit the file and deploy again. |
| Before first deploy only | It names resources, certificates or stored data. Changing it later leaves old resources behind or splits data. |
| Needs a step | Change it only with the guide step named in the row. |

## Account and region

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `awsProfile` | Required | Any string | AWS CLI profile used by every deploy. Empty (`""`) uses your default credentials. | Yes |
| `expectedAccountId` | Required | 12 digits | Deploys refuse to run against any other account. | Before first deploy only |
| `region` | Required | AWS region, such as `eu-west-1` | Where the stacks and their data live. CloudFront's certificate and WAF are always in `us-east-1`. | Before first deploy only |
| `stackSlug` | Domain with dots as dashes (`example-com`) | 1-15 lowercase letters, digits and dashes, starting and ending with a letter or digit | The `<slug>` in every stack name and named resource (`shortlinks-<slug>-…`). | Before first deploy only |

## Domain and names

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `domain` | Required | Lowercase bare domain, such as `example.com`; never `www.…` | The short-link domain. Other hostnames are built on it. | Before first deploy only |
| `hostedZoneId` | Required | Route 53 zone ID, such as `Z0123456789EXAMPLE` | The hosted zone where the deploy writes DNS records. | Before first deploy only |
| `subdomains.app` | `app` | One lowercase DNS label, not `www` | The app lives at `<subdomains.app>.<domain>`. | Before first deploy only |
| `subdomains.auth` | `auth` | One lowercase DNS label, not `www` | Google sign-in runs on `<subdomains.auth>.<domain>`. | Before first deploy only |
| `subdomains.mcp` | `mcp` | One lowercase DNS label, not `www` | Host of the MCP connector, `mcp.<domain>`. | Before first deploy only |
| `mailSubdomain` | `mail` | One lowercase DNS label, not `www` | Emails come from `no-reply@<mailSubdomain>.<domain>`. | Before first deploy only |
| `redirectWww` | `true` | `true`, `false` | `www.<domain>` sends a permanent redirect (301) to `https://<domain>`, keeping the path and query string. `false` creates no `www` record. | Needs a step: `www.<domain>` must have no DNS record before you turn it on |
| `appPricingPlan` | `free` | `free`, `pro`, `payAsYouGo` | Must match the CloudFront plan of the app distribution. Any value but `free` turns on the app's access logs. | Needs a step: [Step 14](deploy/14-cloudfront-plans.md) |

- `subdomains` groups `app` and `auth`. Renaming either means new certificates.
- Renaming `auth` also means a new sign-in domain and a new Google redirect URI. Renaming `app` changes the Cognito sign-in and sign-out URLs.
- Each full app or auth hostname must be at most 64 characters. The deploy stops otherwise.

## People and email

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `adminEmail` | Required | Email address | The admin's Google account. Alarm and budget emails go here unless `alertEmail` is set. | Yes |
| `adminGoogleSub` | Required | Digits only, 1-255 | The admin's Google account ID. Only this account, with a verified email equal to `adminEmail`, is the admin. | Needs a step: [Step 13](deploy/13-admin-sign-in.md) |
| `alertEmail` | Unset (uses `adminEmail`) | Email address or `null` | Receives alarm and budget emails. | Needs a step: confirm the new SNS subscription email after the deploy |
| `contactEmail` | Required | Email address | Receives contact form notices. `/contact` shows it while the form is off. | Yes |
| `operatorName` | Required | 1-100 characters, trimmed | The person or company named on the terms and privacy pages, and on About when `operator` is set, unless `about.signature` replaces it. | Yes |
| `timeZone` | Required | IANA name, such as `Asia/Dubai`, or `UTC` | Days, daily caps and schedules use it. Changing it splits daily stats. | Before first deploy only |
| `googleAnalyticsId` | Unset | GA4 ID, such as `G-ABC123XYZ`, or `null` | Turns on Google Analytics and the consent banner on the public site. Unset: neither. | Yes |

## Features (switches)

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `emailsEnabled` | `false` | `true`, `false` | The app sends no email until `true`. Alarm and budget emails are sent either way. | Needs a step: [Step 16](deploy/16-email.md) |
| `invitesEnabled` | `false` | `true`, `false` | Opens join requests and invites. Invites also need `emailsEnabled`. | Needs a step: [Step 20](deploy/20-invites-on.md) |
| `passUtmTags` | `true` | `true`, `false` | Passes a short link's `utm_*` tags on to the destination. | Yes |
| `allowAiTraining` | `false` | `true`, `false` | robots.txt `Content-Signal` `ai-train=yes` when true, `ai-train=no` when false. | Yes |

## Contact form

`recaptcha` is optional. Unset or `null`: the contact form is off and `/contact` shows `contactEmail`. Set it in [Step 18](deploy/18-contact-form.md).

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `recaptcha` | Unset | Object below, or `null` | A reCAPTCHA Enterprise score-based key for the contact form. | Needs a step: [Step 18](deploy/18-contact-form.md) |
| `recaptcha.projectId` | Required in the object | Google Cloud project ID | The project that owns the key. | Yes |
| `recaptcha.siteKey` | Required in the object | 20-100 letters, digits, `_` and `-` | The site key used by the form. | Yes |
| `recaptcha.minScore` | `0.5` | 0.1-0.9 | Lowest score a message needs to be accepted. | Yes |
| `recaptcha.publishForm` | `true` | `true`, `false` | `false` turns the API on but keeps the email-only `/contact` page. Use it to ship the API first. | Yes |
| `recaptcha.wafRule` | `true` | `true`, `false` | `false` skips the contact WAF rule, for a CloudFront plan with no rule left. Daily caps still apply. | Yes |

## Limits

`limits` is required, but every value in it has a default: `"limits": {}` is valid.

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits` | Required | Object | Holds every setting below. | Yes |

### Links

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.linksPerUserPerDay` | 20 | 1-1,000 | Links each member can create per day. The admin is exempt. | Yes |
| `limits.editCooldownHours` | 24 | 0-168 | Hours between a member's destination edits on one link. The admin is exempt. | Yes |

### Invites and requests

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.openInvitesPerMember` | 5 | 0-50 | Open invites a member can have at once. 0 turns member invites off, except extra slots the admin grants. | Yes |
| `limits.inviteExpiryDays` | 3 | 1-30 | Invite lifetime. | Yes |
| `limits.inviteMemoryDays` | 90 | 0-365 | Days an address from an expired or closed invite cannot be invited by a member. Kept only as a keyed hash. | Yes |
| `limits.inviteEmailsPerDay` | 500 | 0-10,000 | Site-wide invite emails per day. Keep it at or below your SES daily quota. | Yes |
| `limits.pendingRequestDays` | 14 | 1-90 | Days an undecided join request is kept. | Yes |
| `limits.rejectionCooldownDays` | 30 | 0-365 | Days after a rejection before the person can ask again or be invited by a member. The admin's invite overrides it. | Yes |
| `limits.requestReasonMaxChars` | 500 | 50-2,000 | Length of the "Why do you want to join?" answer. | Yes |

### Retention and recovery

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.strangerCleanupDays` | 7 | 1-30 | Days before a sign-in with no membership, invite or request is deleted. | Yes |
| `limits.deletedLinkRecoveryDays` | 7 | 1-30 | Undo window for a deleted link. Then it is purged. | Yes |
| `limits.deletedAccountRecoveryDays` | 7 | 1-30 | Undo window for a deleted account. Then it is purged. | Yes |

### Link checks

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.linkChecksPerDay` | 3,000 | At least 1 | Site-wide Google Web Risk calls per day, everyone included. | Yes |
| `limits.linkChecksPerMemberPerDay` | 150 | At least 1 | Web Risk calls per member per day, failed attempts included. | Yes |
| `limits.maxRedirectHops` | 5 | 0-10 | Redirects followed when a link is checked. | Yes |
| `limits.checkLockSeconds` | 30 | At least 1 | How long a member's running check blocks that member's next check. | Yes |
| `limits.blocklistCacheSeconds` | 60 | 0-300 | How long the blocklist is cached in memory. | Yes |

### Re-check

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.recheckChecksPerDay` | 1,000 | At least 0 | Share of `linkChecksPerDay` kept for the nightly re-check. | Yes |
| `limits.recheckIntervalDays` | 7 | 1-90 | The nightly pass re-checks a link at most this often. | Yes |
| `limits.recheckLookbackDays` | 7 | 1-90 | The nightly pass re-checks only links clicked in the last N days. | Yes |
| `limits.recheckBatchSize` | 50 | 1-500 | Links per re-check batch. | Yes |
| `limits.recheckConcurrency` | 2 | 1-10 | Parallel re-check workers. | Yes |
| `limits.recheckMaxLinksPerNight` | 500 | 1-10,000 | Most links re-checked in one night. | Yes |

### Timeouts

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.fetchTimeoutMs` | 2,000 | 200-5,000 | Timeout per redirect hop. | Yes |
| `limits.webRiskTimeoutMs` | 2,000 | 200-5,000 | Timeout per Web Risk call. | Yes |
| `limits.checkBudgetMs` | 8,000 | 2,000-20,000 | Time for the redirect-following part of a check. The follower gets 1,000 ms less. Web Risk calls follow, under `webRiskTimeoutMs`. | Yes |
| `limits.responseMarginMs` | 2,000 | 500-10,000 | Time kept free after a check to save the link and answer. | Yes |
| `limits.appFunctionTimeoutSeconds` | 15 | 5-29 | App Lambda timeout. CloudFront waits one second longer on `/api/*`. | Yes |
| `limits.fetcherFunctionTimeoutSeconds` | 10 | 2-29 | Link-checker Lambda timeout. | Yes |

### Schedules

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.requestDigestHourLocal` | 9 | 0-23 | Hour, in `timeZone`, of the daily join-request email to the admin. | Yes |
| `limits.requestDigestEveryHours` | false | false, 2, 4, 6 | `false` sends the join-request email once a day at `requestDigestHourLocal`. A number repeats it every that many hours from that hour, round the clock (6 with hour 9: 3:00, 9:00, 15:00, 21:00). Each run emails only when requests are waiting. | Yes |
| `limits.cleanupHourLocal` | 3 | 0-23 | Hour, in `timeZone`, of the daily cleanup and purge job. | Yes |

### Contact

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.contactMessageDays` | 90 | 7-365 | Days a contact message stays in the admin inbox. | Yes |
| `limits.contactMessagesPerDay` | 50 | 1-1,000 | Site-wide contact messages accepted per day. | Yes |
| `limits.contactAssessmentsPerDay` | 200 | 1-10,000 | Site-wide reCAPTCHA assessments per day, bad tokens included. Caps Google calls and cost. | Yes |

### WAF

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.wafRateLimitPer5Min` | 2,000 | 10-2,000,000,000 | Requests per IP per 5 minutes on the short-link domain. | Yes |
| `limits.appWafRateLimitPer5Min` | 300 | 10-2,000,000,000 | Requests per IP per 5 minutes on the app site. | Yes |
| `limits.contactRateLimitPer5Min` | 10 | 10-2,000,000,000 | POST requests per IP per 5 minutes on `/api/contact`. Used only when `recaptcha.wafRule` is on. | Yes |

### Concurrency

Leave all three `null` until your account's Lambda concurrency limit is raised. See [Step 17](deploy/17-reserved-concurrency.md).

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.appReservedConcurrency` | `null` | `null` or at least 1 | Reserved concurrency of the app Lambda. | Needs a step: [Step 17](deploy/17-reserved-concurrency.md) |
| `limits.fetcherReservedConcurrency` | `null` | `null` or at least 1 | Reserved concurrency of the link-checker Lambda. | Needs a step: [Step 17](deploy/17-reserved-concurrency.md) |
| `limits.redirectReservedConcurrency` | `null` | `null` or at least 1 | Reserved concurrency of the redirect Lambda. | Needs a step: [Step 17](deploy/17-reserved-concurrency.md) |

### Budget

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `limits.monthlyBudgetUsd` | 30 | Above 0 | Monthly AWS budget, in US dollars, for the budget alert email. | Yes |

## Blocked codes

`config/blocked-codes.json` lists the words a member cannot use in a custom link code. It is required: copy `config/blocked-codes.example.json` to `config/blocked-codes.json` (git-ignored) and edit it. See [Step 8b](deploy/08b-blocked-codes.md).

- Set `SHORTLINKS_BLOCKED_CODES` to use another path.
- The file holds `groups`, each a list of entries, and an optional `credits` list. Group names are only labels; every entry in every group applies.
- The check in [step 9](deploy/09-install.md) and synth, diff and deploy fail if the file is missing, empty, not valid JSON, has an unknown top-level key, or has an entry that does not compile.
- The file is copied next to the app and MCP Lambda bundles and read at cold start. If it cannot be read, the Lambda fails to start, so a missing list never lets a code through.
- Matching ignores case, `-` and `_`, and treats look-alikes as the letter they imitate: `0` as `o`, `1` and `l` as `i`, `3` as `e`, `4` as `a`, `5` as `s`, `7` as `t`, `8` as `b`. This is the canonical form.

| Entry | Matches a code that |
| --- | --- |
| `word` | contains the word |
| `=word` | is exactly the word |
| `word*` | starts with the word |
| `*word` | ends with the word |
| `a*b` | starts with `a` and ends with `b` (`*` is any run of characters) |
| `/re/` | matches the regular expression, tested on the code without `-` and `_` and on its canonical form |

- Entries other than `/re/` use lowercase letters, digits and `*`, with at least one letter or digit; `=` entries take letters and digits only.
- A regex is also matched against the canonical form of the code, so write `[li]` or `i` for `l` and avoid digits to catch look-alikes.
- The reserved codes (such as the site's own paths) are fixed in code, refused for everyone, and cannot be edited here.
- The admin is exempt from the list in the app; the MCP connector always applies it. See [Members](members.md#links) and [MCP](mcp.md#tools).

## MCP connector

Optional; off by default. Every MCP setting lives here.

| Setting | Default | Allowed | What it does | Change later? |
| --- | --- | --- | --- | --- |
| `mcpEnabled` | `false` | `true`, `false` | `false`: nothing MCP is deployed or published. `true`: the MCP stacks are provisioned. | Yes |
| `mcpPublished` | `false` | `true`, `false` | Publishes the public `/mcp` page, cards, header and footer links, Terms/Privacy lines, discovery files, `Link` headers and robots/sitemap entries. Set it only after the edge check (Step 21). The Connected apps screens do not depend on it. | Yes |
| `mcpPaused` | `false` | `true`, `false` | Kill switch: MCP Lambda reserved concurrency 0; the public page says paused. | Yes |
| `mcpPricingPlan` | `free` | `free`, `pro` | Must match the CloudFront plan of `mcp.<domain>`. `payAsYouGo` is refused. | Yes |
| `mcpReservedConcurrency` | 10 | At least 1 | Reserved concurrency of the MCP Lambda. | Yes |
| `mcpFunctionTimeoutSeconds` | 15 | 5 to 29 | MCP Lambda timeout. | Yes |
| `mcpWafRateLimitPer5Min` | 2,000 | 10 to 2,000,000,000 | Per-IP flood guard on all of `mcp.<domain>`; on Free it is the only WAF limit on `/oauth/*`. | Yes |
| `mcpOauthWafRateLimitPer5Min` | 300 | 10 to 2,000,000,000 | Tight per-IP limit on `/oauth/*` (Pro: path-scoped; Free: not used). | Yes |
| `mcpInvocationsAlarmPer5Min` | 3,000 | At least 1 | Alarm threshold: MCP Lambda invocations per 5 minutes. | Yes |
| `mcpTableMaxWritesPerSecond` | 20 | 1 to 1,000 | MCP table write-rate target (`MaxWriteRequestUnits`, best effort). | Yes |
| `mcpTableMaxReadsPerSecond` | 40 | 1 to 1,000 | MCP table read-rate target (`MaxReadRequestUnits`, best effort). | Yes |
| `mcpDistributionId` | unset | `null` or a CloudFront distribution ID such as `E1ABCDEFGHIJKL` | ID of the `mcp.<domain>` distribution (Mcp stack output `McpDistributionId`); needed for Pro access logs. | Yes, after subscribing the distribution to Pro |
| `mcpOriginSecretVersionId` | unset | `null` or a Secrets Manager version ID | Pins the origin secret version CloudFront sends; set it after rotating the secret so the next deploy updates CloudFront (docs/operations.md). Unset = the current version. | Yes |
| `limits.mcpCallsPerMemberPerMinute` | 20 | 1 to 1,000 | Most MCP tool calls one member can make in a minute; best effort, per Lambda instance. | Yes |
| `limits.mcpCallsPerMemberPerHour` | 100 | 1 to 10,000 | Most MCP tool calls one member can make in a local clock hour. | Yes |
| `limits.mcpCallsPerMemberPerDay` | 200 | 1 to 100,000 | Most MCP tool calls one member can make in a local day. | Yes |
| `limits.mcpStatsCallsPerMemberPerDay` | 50 | 1 to 100,000 | Most `link_stats` calls one member can make in a day. They also count in the totals. | Yes |
| `limits.mcpCallsPerDay` | `null` | `null` or at least 1 | MCP tool calls per day for the whole site. `null` uses the plan default: 20,000 on free, 50,000 on pro. | Yes |
| `limits.mcpConnectionsPerMember` | 3 | 1 to 10 | Live connections one member can hold. | Yes |
| `limits.mcpRegistrationsPerDay` | 100 | 1 to 100,000 | Dynamic client registrations per day, whole site. | Yes |
| `limits.mcpAuthorizeRequestsPerDay` | 2,000 | 1 to 1,000,000 | Authorize requests per day, whole site. | Yes |
| `limits.mcpTokenRequestsPerDay` | 20,000 | 1 to 10,000,000 | Token requests for a real code or connection, per day, whole site. Revokes are not counted. | Yes |
| `limits.mcpTokenRequestsPerGrantPerHour` | 30 | 1 to 1,000 | Token requests per connection per hour. Revokes are not counted. | Yes |

## Rules between settings

The config check refuses a file that breaks any of these.

| Rule | Why |
| --- | --- |
| `subdomains.app` and `subdomains.auth` must differ. | Each needs its own hostname. |
| `checkBudgetMs` + `webRiskTimeoutMs` + `responseMarginMs` ≤ `appFunctionTimeoutSeconds` × 1,000 | A check must finish before the app Lambda times out. |
| `fetchTimeoutMs` ≤ `checkBudgetMs` | One hop cannot outlast the whole check. |
| `fetcherFunctionTimeoutSeconds` × 1,000 ≥ the smaller of `fetchTimeoutMs` × (`maxRedirectHops` + 1) and `checkBudgetMs` | The link checker must live long enough to follow the redirects. |
| With `mcpEnabled`: `subdomains.app`, `subdomains.auth`, `subdomains.mcp` and `mailSubdomain` must all differ. | Each needs its own hostname. |
| `limits.mcpCallsPerDay`, when set, ≤ 20,000 on `mcpPricingPlan` free and 50,000 on pro. | Stays inside the plan's included requests. |
| With `mcpEnabled`: `checkBudgetMs` + `webRiskTimeoutMs` + `responseMarginMs` ≤ `mcpFunctionTimeoutSeconds` × 1,000 | A check must finish before the MCP Lambda times out. |
| With `mcpEnabled`: `checkLockSeconds` ≥ `mcpFunctionTimeoutSeconds` | A check lock outlives the call that took it. |
| With `mcpEnabled`: app + fetcher + redirect + MCP reserved concurrency ≤ 900 | AWS keeps 100 unreserved. |
| `mcpPublished` needs `mcpEnabled`. | Nothing to publish while the connector is off. |
| `mcpPublished` on `mcpPricingPlan` pro needs `mcpDistributionId`. | Copy it from the Mcp stack output `McpDistributionId` after subscribing the distribution to Pro; the first Pro deploy runs unpublished without it. |
| `linkChecksPerDay` × 31 ≤ 100,000 | Stays inside the Web Risk free tier. |
| `linkChecksPerDay` ≥ `maxRedirectHops` + 1 | Room for at least one full check. |
| `recheckChecksPerDay` < `linkChecksPerDay` | The re-check cannot take the whole daily allowance. |
| `linkChecksPerDay` - `recheckChecksPerDay` ≥ `maxRedirectHops` + 1 | Members keep room for at least one full check. |
| `linkChecksPerMemberPerDay` ≥ `maxRedirectHops` + 1 | A member can run at least one full check. |
| `contactAssessmentsPerDay` ≥ `contactMessagesPerDay` | Every accepted message needs an assessment. |
| `checkLockSeconds` ≥ `appFunctionTimeoutSeconds` | The lock outlasts the check it guards. |
| `mcpCallsPerMemberPerMinute` ≤ `mcpCallsPerMemberPerHour` ≤ `mcpCallsPerMemberPerDay` | A shorter window cannot allow more than a longer one. |
| `mcpStatsCallsPerMemberPerDay` ≤ `mcpCallsPerMemberPerDay` | Stats calls also count in the daily total. |
| `appReservedConcurrency` + `fetcherReservedConcurrency` + `redirectReservedConcurrency` ≤ 900, counting only those set | AWS keeps 100 unreserved, assuming the default account limit of 1,000. A lower limit fails at deploy. |
