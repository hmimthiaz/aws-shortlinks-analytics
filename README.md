# aws-shortlinks-analytics

<p align="center">
  <a href="https://claude.com/claude-code"><img alt="Built with Claude Code" src="https://img.shields.io/badge/Built%20with-Claude%20Code-D97757?style=for-the-badge&logo=claude&logoColor=white"></a>
</p>

<p align="center">
  <a href="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/gitleaks.yml"><img alt="Gitleaks" src="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/gitleaks.yml/badge.svg?branch=main"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/hmimthiaz/aws-shortlinks-analytics"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/hmimthiaz/aws-shortlinks-analytics/badge"></a>
  <a href="https://www.bestpractices.dev/projects/17436"><img alt="OpenSSF Best Practices" src="https://www.bestpractices.dev/projects/17436/badge"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
</p>

> **Architected by [Imthiaz Rafiq](https://github.com/hmimthiaz), coded by Claude Code.**
> Imthiaz designed the system, made every product and architecture call, and reviewed and ran each
> deploy. Claude Code wrote the code, tests and docs from those specs.

An invite-only URL shortener with click analytics, deployed to your own AWS account with your own
domain. [dxb.io](https://dxb.io) runs on it.

## Works today

- Short links on your domain (`your.domain/<code>`) with cached 302 redirects.
- A product website (home, About, Contact, Terms, Privacy) and short-link error pages, served from S3, with your own words and images from one private content file.
- A WAF rate limit and a monthly budget alert.
- No visitor IP addresses stored.
- Click logs: requests to your domain land in S3 as Parquet, usually within 15–30 minutes, queryable with Athena.
- Email alarms when the WAF blocks a flood or the redirect Lambda is throttled.
- Daily click stats per link (clicks, bots and previews, top countries, referrer domains and devices), counted from the click logs four times a day into DynamoDB.
- An app at `app.<domain>`: sign in with Google, create, edit, disable and delete links, and read each link's daily stats.
- Members: people join by a member's invite or by a request the admin approves; the admin can block people, and deleted links and accounts can be restored for a while.
- Every new or edited destination is checked: redirects followed, a blocklist, and Google Web Risk; clicked links are re-checked weekly.
- Email through Amazon SES: invites and "You're in" in HTML with a plain-text twin, a daily digest of pending requests and admin alerts.
- A contact form protected by reCAPTCHA Enterprise; messages land in the app's admin Messages page and, with email on, in your inbox.

## Planned

## Cost

The CloudFront flat-rate plan caps CloudFront and WAF costs. Lambda and DynamoDB still bill per
request. The budget only sends alerts; it does not stop spending. Reserved concurrency caps Lambda
once you set it (see `limits.redirectReservedConcurrency`). Click logs add Firehose (per GB ingested and converted), S3 storage and the Athena queries you run; CloudWatch Logs ingestion of the access logs is included in the flat-rate plan (about $0.50/GB without it). Stats add Athena ($5 per TB scanned, at least 10 MB per query, a few queries a day), Step Functions and Lambda, usually cents a month. The app adds a Cognito user pool (Lite plan; one admin is within Cognito's free monthly active users), a Secrets Manager secret (about $0.40/month), and its own CloudFront distribution and web ACL: subscribe it to the Free flat-rate plan (no access logs) or Pro ($15/month, access logs included), otherwise the web ACL is billed at about $5/month plus $1 per rule and app access logs at about $0.50/GB. Link checks add Google Web Risk (free up to 100,000 calls a month; the daily net keeps it inside), and the fetcher, jobs and re-check Lambdas (cents). Email adds Amazon SES ($0.10 per 1,000 emails). The two extra secrets, `shortlinks-<slug>/web-risk` and `shortlinks-<slug>/address-key`, cost about $0.40/month each. The contact form adds reCAPTCHA Enterprise (assessments are free up to Google's monthly free tier; `limits.contactAssessmentsPerDay` caps the calls), one more WAF rule on the app web ACL when the form is on and `recaptcha.wafRule` is not `false` (flat-rate plans include it within their rule count: Free 5, Pro 25; pay-as-you-go about $1/month), and the secret `shortlinks-<slug>/recaptcha` (about $0.40/month).

## Stack

TypeScript, AWS CDK. CloudFront, Lambda, DynamoDB, Cognito (Google sign-in), Kinesis Data
Firehose, S3, Step Functions, Athena, Amazon SES. Google Web Risk for link checks.

## Privacy

No visitor IP addresses are stored. Only the referrer's domain is kept, never the full URL. Raw click logs keep the time, path, status, country, referrer domain, user agent and CloudFront request id for 13 months; no visitor IP address, query string or cookies.

Link destinations are sent to Google Web Risk when a link is created or edited and when it is re-checked; stored redirect chains keep host and path only.

## Deploy your own (work in progress)

### Prerequisites

- An AWS account that is **not** on the AWS Free Tier plan.
- A domain whose Route 53 public hosted zone is in that account. The zone must have **no existing A or AAAA record at the apex** of the domain (CloudFormation cannot take over an existing record; delete it first). Other records, such as mail, are untouched.
- Node.js 24 and pnpm.
- An AWS CLI profile with admin rights (SSO works).

### Configure

```sh
cp config/deploy.example.json config/deploy.json
```

`config/deploy.json` is gitignored. Fields:

| Field | Meaning |
| --- | --- |
| `awsProfile` | Your AWS CLI profile name. Empty uses default credentials. |
| `expectedAccountId` | Deploys refuse to run against any other account. |
| `region` | Region for everything except CloudFront's certificate, WAF and log delivery, which are always in `us-east-1`. |
| `domain` | Your domain, for example `example.com`. |
| `stackSlug` | Optional. The `<slug>` in every stack and resource name (`shortlinks-<slug>-…`; the Glue database uses underscores): 1–15 lowercase letters, digits and dashes, starting and ending with a letter or digit. Unset, it is your domain with dots as dashes (`example-com`). **Set it once, before the first deploy, and never change it.** Changing it later creates new stacks and resources with new names and leaves the old ones behind: some are kept when their stack is deleted (tables, buckets, the user pool, secrets), and the web ACLs cannot be removed or replaced while their distribution is on a CloudFront flat-rate plan. |
| `hostedZoneId` | Route 53 hosted zone ID (Route 53 > Hosted zones). |
| `adminEmail` | Its Google account, pinned by `adminGoogleSub`, is the admin. Members use the app too, with fewer rights. Receives alerts unless `alertEmail` is set. |
| `alertEmail` | Optional. Receives the alarm and budget emails; defaults to `adminEmail`. Changing it needs a deploy and a new SNS subscription confirmation. |
| `contactEmail` | Receives contact form notices. Shown on the site only when the contact form is off (no `recaptcha`). |
| `operatorName` | Named on the terms and privacy pages as the person or company running the service, and on About. |
| `googleAnalyticsId` | Optional GA4 measurement ID (`G-…`). Unset: no analytics and no consent banner. |
| `timeZone` | IANA name. Days and schedules use it. Pick it before the first deploy; changing it later splits daily stats. |
| `adminGoogleSub` | Required. Your Google account ID (digits). Get it from Google's OAuth Playground (see the app site steps), or deploy first with any digits (for example `"0"`), sign in as `adminEmail`: the page shows "Your Google account ID is <digits>: add it to deploy.json as adminGoogleSub and deploy again." Set it and deploy again. Only that Google account, with a verified email equal to `adminEmail`, is the admin. |
| `subdomains.app` | Optional, default `app`. The app lives at `<subdomains.app>.<domain>`. The older key `subdomains.admin` is rejected (see "Upgrading an existing deployment"). |
| `subdomains.auth` | Optional, default `auth`. Google sign-in runs on `<subdomains.auth>.<domain>`. Each label is one lowercase DNS label, the two differ, neither is `www`, and each full hostname is at most 64 characters (the certificate limit). Pick both before the first deploy: renaming later is hard to undo (new certificates, a new Cognito domain, the Google redirect URI must change, and you sign in again). |
| `mailSubdomain` | Optional, default `mail`. Emails come from `no-reply@<mailSubdomain>.<domain>`. One lowercase DNS label, not `www`. |
| `invitesEnabled` | Optional, default `false`. Members can invite only when `true`. Turn it on last, after mail is verified (see "Before inviting anyone"). |
| `emailsEnabled` | Optional, default `false`. The app sends no email (invites, "You're in", the request digest, admin alerts) until `true`. Alarm emails (through the SNS topic subscribed to `alertEmail`) and budget emails are sent either way. Turn it on only after mail is verified. |
| `redirectWww` | Optional, default `true`. `www.<domain>` answers every request with a permanent redirect (301) to `https://<domain>`, keeping the path and query string. The deploy adds `www` to the certificate and the distribution and creates its DNS records. `false` leaves `www` without a DNS record. Before the first deploy with it on, check that `www.<domain>` has no record yet: `aws route53 list-resource-record-sets --profile <profile> --hosted-zone-id <hostedZoneId> --query "ResourceRecordSets[?Name=='www.<domain>.']"` must print `[]`; delete any old record first, or the deploy fails and rolls back. `domain` itself must be the bare domain, never `www.…`. |
| `passUtmTags` | Optional, default `true`. Passes a short link's `utm_*` tags on to the destination (see "UTM tags"). |
| `appPricingPlan` | Optional, default `free`. `free`, `pro` or `payAsYouGo`: must match the plan you chose for the `app.<domain>` distribution in the CloudFront console. Any value but `free` turns on the app's access logs (see "The app"). |
| `recaptcha` | Optional. `{ projectId, siteKey, minScore, publishForm, wafRule }` of a reCAPTCHA Enterprise score-based key for `<domain>`; `minScore` 0.1–0.9, default 0.5. Unset (`null`): the contact form is off and `/contact` shows `contactEmail`. The API key is the secret `shortlinks-<slug>/recaptcha` (see "Contact form"). |
| `recaptcha.publishForm` | Default `true`. `false` turns the API on but keeps the site on the email-only `/contact` page; used to stage a release (API first, then the form). |
| `recaptcha.wafRule` | Default `true`. `false` skips the `contact-rate-limit-per-ip` WAF rule (for a CloudFront flat-rate plan with no rule left; the daily caps still apply). |
| `limits.linksPerUserPerDay` | Links each user can create per day. |
| `limits.redirectReservedConcurrency` | `null` (default) or at least 1: reserved concurrency of the redirect Lambda. Leave all three reserved values `null` until your account's Lambda concurrency limit is raised (new accounts often start at 10; request 1,000 in Service Quotas). The three together must be at most 900 so AWS keeps 100 unreserved. |
| `limits.monthlyBudgetUsd` | Monthly budget for the alert. |
| `limits.wafRateLimitPer5Min` | WAF limit: requests per IP per 5 minutes. |
| `limits.appWafRateLimitPer5Min` | App WAF limit: requests per IP per 5 minutes on the app site. Default 300. |
| `limits.openInvitesPerMember` | Open invites a member can have at a time (0 turns member invites off). Default 5, 0–50. |
| `limits.inviteExpiryDays` | Invite lifetime. Default 3, 1–30. |
| `limits.inviteMemoryDays` | Days an invite's address once it expires unused or is closed because its sender was blocked or deleted their account (kept only as a keyed hash) cannot be invited again. Default 90, 0–365. |
| `limits.inviteEmailsPerDay` | Site-wide invite emails per day; keep it at or below your SES daily quota. Default 500, 0–10,000. |
| `limits.pendingRequestDays` | Days an undecided join request is kept. Default 14, 1–90. |
| `limits.rejectionCooldownDays` | Days after a rejected request before the person can ask again or be invited by a member (the admin can invite them at any time). Default 30, 0–365. |
| `limits.requestReasonMaxChars` | Length of the "Why do you want to join?" text. Default 500, 50–2,000. |
| `limits.strangerCleanupDays` | Days before a sign-in with no membership, invite or request is deleted. Default 7, 1–30. |
| `limits.deletedLinkRecoveryDays` | Undo window for a deleted link; then it is purged. Default 7, 1–30. |
| `limits.deletedAccountRecoveryDays` | Undo window for a deleted account; then it is purged. Default 7, 1–30. |
| `limits.editCooldownHours` | Hours between a member's destination edits on one link (the admin is exempt). Default 24, 0–168. |
| `limits.linkChecksPerDay` | Site-wide Google Web Risk calls per day, everyone included. Default 3,000, at least `maxRedirectHops` + 1, and × 31 at most 100,000 (the free tier). |
| `limits.recheckChecksPerDay` | Share of `linkChecksPerDay` reserved for the nightly re-check. Default 1,000, less than `linkChecksPerDay`, leaving at least `maxRedirectHops` + 1 for members. |
| `limits.linkChecksPerMemberPerDay` | Web Risk calls per member per day, failed attempts included. Default 150, at least `maxRedirectHops` + 1. |
| `limits.recheckIntervalDays` | A link is re-checked at most this often. Default 7, 1–90. |
| `limits.recheckLookbackDays` | Only links clicked in the last N days are re-checked. Default 7, 1–90. |
| `limits.recheckBatchSize` | Links per re-check batch. Default 50, 1–500. |
| `limits.recheckConcurrency` | Parallel re-check workers. Default 2, 1–10. |
| `limits.recheckMaxLinksPerNight` | Most links re-checked in one night. Default 500, 1–10,000. |
| `limits.maxRedirectHops` | Redirects followed when a link is checked. Default 5, 0–10. |
| `limits.fetchTimeoutMs` | Timeout per redirect hop. Default 2,000, 200–5,000, at most `checkBudgetMs`. |
| `limits.webRiskTimeoutMs` | Timeout per Web Risk call. Default 2,000, 200–5,000. |
| `limits.checkBudgetMs` | Time for one whole link check. Default 8,000, 2,000–20,000 (the redirect follower gets 1,000 less), and `checkBudgetMs` + `webRiskTimeoutMs` + `responseMarginMs` at most `appFunctionTimeoutSeconds` × 1,000. |
| `limits.checkLockSeconds` | How long one member's running check blocks another. Default 30, at least `appFunctionTimeoutSeconds`. |
| `limits.appFunctionTimeoutSeconds` | App Lambda timeout; CloudFront waits one second longer on `/api/*`. Default 15, 5–29. |
| `limits.fetcherFunctionTimeoutSeconds` | Link-checker Lambda timeout. Default 10, 2–29, and × 1,000 at least the smaller of `fetchTimeoutMs` × (`maxRedirectHops` + 1) and `checkBudgetMs`. |
| `limits.responseMarginMs` | Time kept free after a check to save the link and answer. Default 2,000, 500–10,000. |
| `limits.blocklistCacheSeconds` | How long the blocklist is cached in memory. Default 60, 0–300. |
| `limits.requestDigestHourLocal` | Hour (in `timeZone`) of the daily join-request email to the admin. Default 9, 0–23. |
| `limits.cleanupHourLocal` | Hour (in `timeZone`) of the daily cleanup and purge job. Default 3, 0–23. |
| `limits.contactMessageDays` | Days a contact message stays in the admin inbox. Default 90, 7–365. Backups keep deleted items up to 35 days more. |
| `limits.contactMessagesPerDay` | Site-wide contact messages accepted per day (days in `timeZone`). Default 50, 1–1,000. |
| `limits.contactAssessmentsPerDay` | Site-wide reCAPTCHA assessments per day, bad tokens included; caps Google calls and cost. Default 200, 1–10,000, at least `contactMessagesPerDay`. |
| `limits.contactRateLimitPer5Min` | App WAF limit on `/api/contact`: requests per IP per 5 minutes. Default 10 (WAF's minimum). |
| `limits.appReservedConcurrency` | `null` (default) or at least 1: reserved concurrency of the app Lambda; see `redirectReservedConcurrency`. |
| `limits.fetcherReservedConcurrency` | `null` (default) or at least 1: reserved concurrency of the link-checker Lambda; see `redirectReservedConcurrency`. |

### Install and check

```sh
pnpm install
pnpm run gate
```

### Bootstrap (once per account)

```sh
pnpm run bootstrap
```

### Deploy

```sh
pnpm run deploy
```

This checks the account first. Preview changes with `pnpm run diff`. A new install deploys the current version as is; an existing deployment follows "Upgrading an existing deployment" below.

### What the deploy creates today

The stack `shortlinks-<slug>-app` is the shared core (link and stats tables, the redirect site, stats and jobs); `shortlinks-<slug>-admin` is the `app.<domain>` site (sign-in, the app Lambda and its distribution).

A TLS certificate and WAF web ACL in `us-east-1`; a DynamoDB table (kept if the stack is deleted); a private S3 bucket for the website; the redirect Lambda; a CloudFront distribution for your domain with DNS records; a monthly AWS Budgets alert; a third stack in `us-east-1` that sends CloudFront access logs to a one-day log group and on to a Firehose stream, which writes Parquet files to a private S3 bucket (kept if the stack is deleted) with a Glue table for Athena; a stats state machine with two schedules, two Lambdas, an error log group, a DynamoDB table for daily totals, an Athena workgroup and a query results bucket (results deleted after 7 days); a fourth stack (`shortlinks-<slug>-admin`, its name from before the rename) with a Cognito user pool (Google sign-in on `auth.<domain>`), the app Lambda, a private bucket for the app pages and a CloudFront distribution for `app.<domain>` with its own certificates and web ACL (the user pool is kept if the stack is deleted); with `appPricingPlan` other than `free`, the logs stack also sends the app distribution's access logs to their own 30-day log group; the secret `shortlinks-<slug>/address-key` (kept if the stack is deleted); and the jobs Lambda `shortlinks-<slug>-jobs` with the daily schedules `shortlinks-<slug>-cleanup` and `shortlinks-<slug>-digest` and a rule for mail events. The app stack also holds the link checker: the fetcher Lambda, the re-check Lambda `shortlinks-<slug>-recheck` with its nightly schedule and failure alarm, and the SES sending identity `<mailSubdomain>.<domain>` with its DKIM records, configuration set `shortlinks-<slug>-mail` and bounce and complaint alarms. The Google Web Risk key is a secret you create yourself (`shortlinks-<slug>/web-risk`); the deploy only reads it. The site's binary uploads (fonts, icons, your images) go to the website bucket, and with `recaptcha` the app web ACL gets the `contact-rate-limit-per-ip` rule. The reCAPTCHA key is a secret you create (`shortlinks-<slug>/recaptcha`); the deploy only reads it.

### Website

The public pages live in `site/` (`index.html`, `about.html`, `contact.html`, `terms.html`, `privacy.html`, `404.html`, `link-disabled.html`, `link-removed.html`, `assets/`, and `partials/`, which is inserted into pages and never uploaded on its own). Placeholders in them are filled in at deploy time. These values work in every text file (HTML, CSS, JS, SVG, TXT), HTML-escaped:

| Placeholder | Becomes | Example |
| --- | --- | --- |
| `{{SITE_NAME}}` | Your domain | `example.com` |
| `{{SITE_LABEL}}` | The domain before the last dot | `example` |
| `{{SITE_TLD}}` | The last dot and what follows | `.com` |
| `{{CONTACT_EMAIL}}` | `contactEmail` | `you@example.com` |
| `{{OPERATOR_NAME}}` | `operatorName` | `Your Name` |
| `{{MAIL_DOMAIN}}` | The mail domain, `<mailSubdomain>.<domain>` | `mail.example.com` |
| `{{APP_HOST}}` | The app's host name | `app.example.com` |
| `{{APP_URL}}` | The app's address | `https://app.example.com/` |
| `{{SOURCE_URL}}` | `sourceUrl` from your site content, or this repository | `https://github.com/you/repo` |
| `{{SOURCE_REPO}}` | The last part of `{{SOURCE_URL}}` | `repo` |
| `{{README_URL}}` | This README under `{{SOURCE_URL}}` | `https://github.com/you/repo/blob/main/README.md` |
| `{{YEAR}}` | The year of the deploy | `2026` |
| `{{INVITE_EXPIRY_DAYS}}` | `limits.inviteExpiryDays` | `3 days` |
| `{{INVITE_MEMORY_DAYS}}` | `limits.inviteMemoryDays` | `90 days` |
| `{{PENDING_REQUEST_DAYS}}` | `limits.pendingRequestDays` | `14 days` |
| `{{REJECTION_COOLDOWN_DAYS}}` | `limits.rejectionCooldownDays` | `30 days` |
| `{{STRANGER_CLEANUP_DAYS}}` | `limits.strangerCleanupDays` | `7 days` |
| `{{DELETED_LINK_RECOVERY_DAYS}}` | `limits.deletedLinkRecoveryDays` | `7 days` |
| `{{DELETED_ACCOUNT_RECOVERY_DAYS}}` | `limits.deletedAccountRecoveryDays` | `7 days` |
| `{{CONTACT_MESSAGE_DAYS}}` | `limits.contactMessageDays` | `90 days` |

The top-level pages also take these; any other `{{...}}` in a page fails the deploy:

| Placeholder | Becomes |
| --- | --- |
| `{{SECTION:<name>}}` | A built-in part of the page, such as `head`, `header`, `footer` or `faq`, filled from your site content |
| `{{ICON:<name>}}`, `{{ICON:<name>\|<classes>}}` | A Lucide icon; its CSS classes default to `size-4` |
| `{{TOC}}` | A contents list linking every `<h2 id="...">` on the page |
| `{{ANALYTICS_POLICY}}` | `partials/analytics-policy.html`, only with `googleAnalyticsId` |

Edit them and run `pnpm run deploy`; the deploy uploads them and clears the CloudFront cache. The pages are served at `/`, `/about`, `/contact`, `/terms` and `/privacy`, and files at `/site/...`; every other path is a short link. The error pages (404 and 410) are marked `noindex`. The site pages are served by the redirect Lambda, which caches them, so they can take up to 5 minutes to show your changes.

For search engines, `robots.txt` allows only the five site pages, `/site/` and `/sitemap.xml`, and points to the sitemap; the sitemap lists those pages on the bare domain (never short links) with a `lastmod` date, and each of them declares its canonical address there. Pages share a social card (`socialImage`) and icons. After the first deploy with `www` redirected, ask your search console to re-index the site.

With `googleAnalyticsId` set, every indexed public page (not the error pages) loads `site/assets/consent.js`, which loads Google Analytics 4 with Google Consent Mode: analytics and all advertising storage are denied until the visitor clicks Accept on the banner, and advertising stays denied. The choice is kept in the browser's `localStorage` (key `consent-analytics`), and the footer's "Cookie settings" button reopens the banner. Remove `googleAnalyticsId` and deploy to turn analytics, the banner and the privacy page's analytics section off. The app and short-link redirects are never tracked.

To re-render the icons, run `pnpm run icons svg <dir>`, screenshot each size from the SVGs with `playwright-cli`, then run `pnpm run icons ico <dir>`.

### Your site's content

Your own words and images live in one private file, `config/site.json`. It is git-ignored; set `SHORTLINKS_SITE` to use another path. Start from `config/site.example.json`. With no file you get a neutral site.

Images go in `config/site-assets/`: `.png`, `.jpg`/`.jpeg`, `.webp` or `.avif` (no SVG), at most 1 MB each and 20 files. Every image needs an `alt`, unless it has `"decorative": true`.

Images you remove stay in the website bucket (so pages cached for up to 5 minutes keep working) until you delete them by hand: `aws s3 rm s3://<website-bucket>/site/assets/custom/<file> --profile <profile>`.

Keys:

- `sourceUrl`, `footerNote` (`{heart}` and `{flag:xx}` are replaced by a heart and a flag) and `socialImage` (1200×630).
- `operator`: `url`, `bio`, `photo` and `socials` (networks: linkedin, github, x, instagram, facebook, youtube, threads, bluesky, mastodon, medium, website).
- `home`: `badge`, `headline`, `headlineAccent`, `intro`, `closingHeadline` and `extraFaq` (0-6 entries).
- `about`: `title`, `blocks`, `signature` and `disclaimer`.
- `legal.terms`: `independenceExtra` and `extraBlocks`. `legal.privacy.extraBlocks`. Headings in either page's `extraBlocks` also appear in that page's "On this page" list, so none may share a title with a built-in heading on the same page.

Block types: paragraph, heading, image (`width` is `text` or `full`), quote, list, timeline (1-8 items, `highlight`), callout and button; at most 40 blocks a page.

Text may use `**bold**`, `*italic*` and `[label](url)`; a link is `https://`, `/path` or `mailto:` only. Caps: titles 120 characters, paragraphs 2,000, captions 200, FAQ answers 1,000. Links to other sites open in a new tab.

Feature cards, How to join and the product picture always follow the product's settings. Any bad value fails the synth and names the field.

### Flat-rate CloudFront plan

After the first deploy, open CloudFront in the console, select the distribution for your domain, and subscribe it to the **Pro** plan ($15/month, no overage charges). Without it the stack still works on pay-as-you-go pricing (CloudFront requests, WAF and the referrer function are then billed per use). Never the Free plan: it refuses access logs, and click analytics depend on them. The `app.<domain>` distribution may be on Free (no access logs) or on Pro or pay-as-you-go with `appPricingPlan` set to match (see "The app"). The stack uses only AWS-managed cache, origin request and response headers policies because the Pro plan does not allow custom ones; keep it that way.

### UTM tags

With `passUtmTags` (top-level, default `true`), a visitor who opens `https://<domain>/<code>?utm_source=newsletter` lands on the destination with `utm_source=newsletter` added. Only `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and `utm_content` pass, each at most 100 characters of letters, digits, spaces and `. _ ~ : -`; anything else after the `?` is dropped. A tag the destination already sets keeps the destination's value. Destinations signed with `X-Amz-Signature`, `X-Goog-Signature`, `Signature` or `sig` get nothing added, since that would break the signature. The tags are added by a CloudFront Function after the cache lookup, so cached redirects never carry one visitor's tags to another, and the query string is never logged or counted. Link checks follow the stored destination without visitor tags: the tags cannot change the destination's host, but a destination that redirects differently depending on a UTM value is not checked for each value. `false` removes the function.

### Check redirects

Create a link with the custom code `smoke1` to `https://example.org` in the app (codes are never reused; use a new one each time).

```sh
curl -sI https://example.com/smoke1     # HTTP/2 302, location: https://example.org/
curl -sI https://example.com/SMOKE1     # same: codes are case-insensitive
curl -sI https://example.com/nope123    # HTTP/2 404
curl -sI https://example.com/           # HTTP/2 200 (landing page)
curl -sI 'https://example.com/smoke1?utm_source=news&x=1'  # HTTP/2 302, location: https://example.org/?utm_source=news
curl -sI 'https://www.example.com/smoke1?a=b%20c&a=d'  # HTTP/2 301, location: https://example.com/smoke1?a=b%20c&a=d
```

The `www` redirect is sent by CloudFront before any short-link lookup, so it is never counted as a click. `http://www.<domain>` takes two 301s (to `https`, then to the bare domain). It rebuilds the query string, so repeated keys are grouped (`a=1&b=2&a=3` becomes `a=1&a=3&b=2`) and `+` becomes `%20`, and a key with no value gains an `=`; short links ignore query parameters other than UTM tags, so this never changes where a link goes.

Redirects are cached for up to 60 seconds, so a disabled link can keep working for up to a minute.

### The app

The hostnames below use the default subdomains; with `subdomains` set, use yours.

1. Google client, before the first deploy: Google Cloud console > APIs & Services > OAuth consent screen (External; scopes `openid`, `email`, `profile`; add yourself as a test user while the app is in *Testing*) > Clients > Create client > *Web application*. Authorized JavaScript origin `https://auth.<domain>`; authorized redirect URI `https://auth.<domain>/oauth2/idpresponse`.
2. Store the client ID and secret in Secrets Manager, never in the shell history: write `{"clientId":"…","clientSecret":"…"}` to a file only you can read (`umask 077`), then run `aws secretsmanager create-secret --profile <profile> --region <region> --name shortlinks-<slug>/google-oauth --secret-string file://<file>` and delete the file. The deploy fails at the Google provider if this secret is missing.
3. Deploy (`pnpm run deploy`). `adminGoogleSub` is required: if you do not know your Google account ID yet, set any digits (for example `"0"`) for this first deploy. The `auth.<domain>` certificate can take up to an hour to work after the first deploy.
4. CloudFront console > the `app.<domain>` distribution > subscribe it to the **Free** plan (no access logs), or to **Pro** (or leave it on pay-as-you-go) and set `appPricingPlan` to `pro` (or `payAsYouGo`) to match. Then its access logs go to `/aws/vendedlogs/shortlinks-<slug>/app-access` (kept 30 days, the same fields as click logs: no IP addresses, cookies or query strings) and never reach the click stats. Change the plan before deploying with a non-`free` value, and deploy with `free` before moving back to Free: the Free plan refuses access logs. Leave the hosted zone attached to the redirect distribution's plan. The `shortlinks-<slug>-admin` stack uses only AWS-managed cache, origin request and response headers policies and its own web ACL `shortlinks-<slug>-admin-acl` (`limits.appWafRateLimitPer5Min` requests per IP per 5 minutes, default 300); keep it that way, and never rename that web ACL.
5. If you already know your Google account ID, set `adminGoogleSub` before the first deploy and skip the second: get it from Google's OAuth Playground (`https://developers.google.com/oauthplayground`, authorize `openid` and `userinfo.email`, exchange the code, then GET `https://openidconnect.googleapis.com/v1/userinfo`; the `sub` value is the ID, the same in every app). With placeholder digits the first deploy is two deploys. Open `https://app.<domain>/` and sign in with Google as `adminEmail`: the page shows your Google account ID. Add it to `config/deploy.json` as `"adminGoogleSub": "<id>"`, run `pnpm run deploy` again, reload. Only that Google account, with a verified email equal to `adminEmail`, is the admin; any other account is a stranger until it joins and sees the screens described under "Members, requests and invites" (without an ID).
6. Sessions: cookies only (no tokens in page script); a sign-in lasts up to 7 days; signing out revokes it. Edits reach visitors within 60 seconds. Lists load 25 items at a time with "Load more", newest first (All links included, through the index `gsi2`: `gsi2pk = LINK`, `gsi2sk = <createdAt>#<code>`). Search and filters run on the server over everything, not just the loaded rows; a search may return fewer than 25 items with "Keep searching" when it stops at its read budget. The exception is a member's own Invites page, which loads 100 invites at a time with no search or filters.
7. Changing the Google client secret: update the secret value, then copy it into Cognito. `update-identity-provider` replaces the whole provider-details map, and the saved map contains the client secret, so keep it in a private temporary folder. CloudFormation does not re-read an unchanged secret reference.

   ```sh
   umask 077; d=$(mktemp -d)
   aws cognito-idp describe-identity-provider --profile <profile> --region <region> --user-pool-id <pool id> --provider-name Google --query IdentityProvider.ProviderDetails > "$d/provider.json"
   # edit only client_secret in "$d/provider.json"
   aws cognito-idp update-identity-provider --profile <profile> --region <region> --user-pool-id <pool id> --provider-name Google --provider-details "file://$d/provider.json"
   rm -rf "$d"
   ```
8. Names and pictures: each sign-in maps the Google name and profile picture address to the user pool's standard `name` and `picture` attributes; the app keeps them on the member record (and a pending request) from the latest sign-in, name cleaned and capped at 100 characters, picture only from `https://*.googleusercontent.com`. The app shows them in the header, on the Account page and on the admin's Members, Requests and Blocks pages and a member's "invited by". On an accepted invite the admin sees who joined by email and name; a member sees only the name of the person who joined, and only while that person is an active member, never their email; the browser loads the picture from Google without a referrer and shows initials if it fails. The image is never copied. Members who joined earlier get theirs at their next sign-in.
9. Look and feel: the site's look, with its own daisyUI themes `dxb-light` and `dxb-dark` and the Inter font shipped with the app (`/fonts/inter-latin.woff2`, allowed by the CSP's `font-src 'self'`). Appearance in the user menu is System (follows the device, including macOS Auto), Light or Dark, and is saved in the browser only. QR codes for short links are made in the browser (PNG and SVG), and scans count as clicks.

### Members, requests and invites

The admin is the one Google account matching `adminEmail` and `adminGoogleSub`. Everyone else who signs in is a stranger until they join by an invite or an approved request. Screens a person can see before the app, in the site's look (Inter, a two-tone headline, the sunset glow; a calm grey glow for bad news): sign-in ("Hello there. Good to see you.", with a Google-styled "Sign in with Google" button, and "Welcome aboard." after an invite link); "Almost there. Tell us about you." with a request form ("Why do you want to join?", up to `requestReasonMaxChars` (500) characters), or "Members only, for now." when requests are closed; "Request sent. Sit tight." with three steps; "Not this time." with the date they may ask again; "Your account is blocked." with a "Contact us" button (the contact form, or `contactEmail` when the form is off); "Changed your mind? It's not too late." with "Restore my account", or "This account is closed." once it can't be restored; and "Be right back." when the server is down. A signed-in person sees their email and "Sign out" at the top. Inside the app, a footer shows "© year domain · Contact · Privacy · Terms".

- **Requests.** Pending for `pendingRequestDays` (14), then deleted with the person's sign-in record. The admin approves or rejects under Requests. A rejected person (by Google account and by email address) can ask again after `rejectionCooldownDays` (30) and cannot be invited by a member before then; the admin can still invite them.
- **Invites.** Off until the owner sets `invitesEnabled` and `emailsEnabled` to `true` (both `false` by default; mail must be verified first, see "Email (SES)"). Each member has `openInvitesPerMember` (5) open invites at a time, plus any extra the admin grants. An invite works only for that address, which must be a Google account (Gmail or Google Workspace; a Workspace address needs the token's `hd` to match its domain), and expires after `inviteExpiryDays` (3). The invite is mailed to, and listed as, the address as typed; limits, blocks and the invite's match at sign-in use the normalised address (lower case; for Gmail, dots and anything after `+` dropped). Invites cannot be cancelled: an open invite stays open until it is accepted or expires, and the slot frees then. An invite that expires unused, or is closed because its sender was blocked or deleted their account, keeps a keyed hash of the address for `inviteMemoryDays` (90), refusing new invites to it. One live invite per address, except that the admin can send another invite to an address that already has a live one. An address that belongs to a member (active, or deleted and still restorable) refuses every invite, the admin's included, with "This person is already a member." (409 `already_member`); a blocked member's address gets the usual "We can't invite this address.", so a block is never revealed. Joining marks the keyed hash of the address with the member; the mark has no expiry and is removed when the account is purged. Members who joined before this release need the one-off backfill (see "Upgrading an existing deployment"). The admin is exempt from these invite limits, but not from `linkChecksPerDay`.
- **Links.** Members get random codes only, at most `linksPerUserPerDay` (20) new links a day, and one destination change per link every `editCooldownHours` (24). Links disabled for safety or by the admin are locked for members, and the admin cannot switch on a link its owner switched off. Deleting a link stops it at once and keeps it under "Deleted" for `deletedLinkRecoveryDays` (7); then the cleanup job purges it (destination, owner and all stats; the code stays as a tombstone and is never reused). The admin sees every link under "All links" (`/api/admin/links`).
- **Accounts.** "Delete my account" stops the member's links and closes open invites. Signing in within `deletedAccountRecoveryDays` (7) offers "Restore my account", unless the admin deleted it: an admin deletion cannot be undone. After that everything is purged and the person can be invited again as a new member. Blocking is reversible and stops all of the member's links (410 "link removed") within about a minute. A blocked person's Google account ID and email stay on record indefinitely, so they cannot request, be invited or come back. The admin can also block an email or Google account ID with no member behind it; a member an email block missed (just joined, or their Google email changed) is blocked in full when they next sign in. Blocking an account its owner deleted keeps the deletion: the account is still purged, and the block stays after the purge; removing that block never restores the account.
- **Cleanup.** The schedule `shortlinks-<slug>-cleanup` runs the jobs Lambda `shortlinks-<slug>-jobs` daily at `cleanupHourLocal` (3):00 in `timeZone`. It deletes sign-in records of strangers older than `strangerCleanupDays` (7) with no membership, live request or open invite, deletes expired requests and invites, and purges expired deletions. It resumes where it stopped.
- **Address key.** The secret `shortlinks-<slug>/address-key` is created by the deploy with a random value and kept if the stack is deleted. Do not delete or rotate it: invite memory and rejection records are keyed with it.
- **Workspace domain.** The Cognito user pool has the custom attribute `hd` (mapped from Google's `hd` claim). A Cognito custom attribute can never be removed.

### Link safety

Every create and destination edit runs, in order:

1. The destination rules: http(s), no credentials, at most 2048 characters, not `<domain>` or any of its subdomains.
2. The fetcher Lambda `shortlinks-<slug>-fetcher` follows up to `maxRedirectHops` redirects (default 5). It sends GET requests, never reads the body, keeps no cookies and identifies itself as `<domain>-link-check/1.0 (+https://<domain>/)`. It uses ports 80 and 443 only, requires every DNS answer to be a public address, and pins the connection to the checked address. Each hop is limited by `fetchTimeoutMs`, the whole check by `checkBudgetMs`. It has no AWS permissions beyond its own logs.
3. Every address found is matched against the blocklist and sent to Google Web Risk (full address, query included; Lookup API `uris.search`).

A destination that cannot be visited is allowed after checking the addresses collected so far. A redirect to a forbidden address, or more than `maxRedirectHops` redirects, is refused. A Web Risk failure refuses the link ("Couldn't check this link right now. Try again."). Each link stores `redirectChain` (host and path only, never query strings) and `lastCheckedAt`.

**Daily safety net.** At most `linkChecksPerDay` (default 3,000) Web Risk calls a day for everyone, admin included, of which `recheckChecksPerDay` (default 1,000) is kept for the re-check. At most `linkChecksPerMemberPerDay` (default 150) per person. Each check reserves `maxRedirectHops` + 1 calls and returns what it did not use. On a limit, checks are refused until the next local day and the admin is told by email once a day (with `emailsEnabled` off, nothing is sent; see "Email (SES)"). One check runs at a time per person (`checkLockSeconds`).

**Web Risk setup (owner, Google Cloud console).**

1. Enable the Web Risk API.
2. Create an API key restricted to the Web Risk API.
3. Google's Lookup quotas are per minute, not per day: lower the `SearchUris` per-minute quota to a small value such as 60.
4. Add a billing budget alert.

The app enforces the daily ceiling (`linkChecksPerDay`); config validation keeps `linkChecksPerDay` × 31 under Google's free 100,000 calls a month.

**Secret.** The deploy does not need it; without it every check answers 503. Write the key to a file with an editor, never on the command line:

```sh
umask 077
# edit <file> so it contains {"apiKey":"…"}
aws secretsmanager create-secret --profile <profile> --region <region> --name shortlinks-<slug>/web-risk --secret-string file://<file>
rm <file>
```

To rotate, write the new key to the file the same way, then run `aws secretsmanager put-secret-value --profile <profile> --region <region> --secret-id shortlinks-<slug>/web-risk --secret-string file://<file>` and remove the file. Running functions pick it up on their next cold start.

**Blocklist** (app page "Blocklist"). When a report names a fake-official domain, add it on the Blocklist page.

- A domain entry blocks that host and everything under it, never above or beside.
- An address entry blocks that page and everything below that path (query, fragment, http/https and `www.` ignored; `/abc123` does not block `/abc1234`).
- Public suffixes (`com`, `co.uk`, …) and `<domain>` with its subdomains are refused; platform suffixes such as `github.io` need a confirmation.
- Adding shows a draft with how many links it would disable (counted in the background by `shortlinks-<slug>-jobs`). Confirm (available once the count shows) disables matching links in the background in two passes `blocklistCacheSeconds` apart; visitors see "link removed" within about 2 minutes.
- Removing an entry does not re-enable links: it moves to Removed, where "Re-enable the links it disabled" stays available when it disabled any. A link another active entry also matches stays blocked under that entry.
- The jobs Lambda role has these AWS permissions: on the data table `GetItem`, `Query`, `Scan`, `UpdateItem`, `PutItem`, `DeleteItem`, `ConditionCheckItem` and `BatchWriteItem`, plus `Query` on its `gsi1` index; on the stats table `Query` and `BatchWriteItem` (purge); on the user pool `cognito-idp:ListUsers` and `cognito-idp:AdminDeleteUser` (cleanup and purge of sign-in records); `ses:SendEmail` on the mail identity and the configuration set `shortlinks-<slug>-mail`; `secretsmanager:GetSecretValue` and `secretsmanager:DescribeSecret` on the secret `shortlinks-<slug>/address-key`; and writing to its own log group. Re-enable lists the blocklist with a Query.

**Re-check.** `shortlinks-<slug>-recheck` runs daily at 02:45 in `timeZone`. Links clicked in the last `recheckLookbackDays` and not checked for `recheckIntervalDays` are re-followed (up to `recheckMaxLinksPerNight`, `recheckBatchSize` at a time, `recheckConcurrency` in parallel). A bad link is disabled with a notice and the admin is told. A Web Risk outage stops the run without disabling anything. An unreachable destination keeps its stored chain.

To check every active link once (do this before inviting anyone):

```sh
aws lambda invoke --profile <profile> --region <region> --function-name shortlinks-<slug>-recheck --invocation-type Event --cli-binary-format raw-in-base64-out --payload '{"mode":"all"}' /dev/null
aws logs tail /aws/lambda/shortlinks-<slug>-recheck --profile <profile> --region <region> --since 30m
```

Repeat the invoke after each run until a run's `Re-check finished` shows `"done":true`. A run that checked links reports `false`; the next run finds nothing left. On later days, repeat if it stopped at the daily share.

**Lambda concurrency.** Link checks hold the app and fetcher functions for seconds; set `fetcherReservedConcurrency` only after raising the account limit.

### Click logs

CloudFront writes an access log record for each request to the log group `/aws/vendedlogs/shortlinks-<slug>/redirect-access` (kept 1 day). The stack `shortlinks-<slug>-logs` in `us-east-1` sends them through the Firehose stream `shortlinks-<slug>-access-logs`, which buffers up to 15 minutes and writes Parquet files to a private S3 bucket (kept 13 months, and kept if the stack is deleted). The Glue database `shortlinks_<slug with underscores>` holds the table `redirect_access`. Columns, all strings: `ts_ms`, `request_id`, `method`, `uri_stem`, `status`, `country`, `user_agent`, `referrer_host`, `edge_result_type`, `behavior`, `dt`.

Never logged: IP address, `X-Forwarded-For`, port, query string, cookies, full referrer, ASN.

Logs usually show up 15–30 minutes after the click. CloudFront delivers logs on a best-effort basis and can be later.

Files sit under `access/dt=YYYY-MM-DD-HH/`, in UTC, by the hour the record arrived. A click can land in an earlier or later hour's folder, so filter on `ts_ms`, not only on `dt`.

To check them, run this in Athena:

```sql
SELECT dt, uri_stem, status, country, referrer_host
FROM "shortlinks_example_com"."redirect_access"
WHERE dt >= '2026-12-02-00'
ORDER BY ts_ms DESC
LIMIT 20;
```

Athena needs a query result location: pick the workgroup `shortlinks-<slug>-stats` in the Athena console (it has one; each query may scan at most 1 GB), or set one for the primary workgroup.

### Click stats

The state machine `shortlinks-<slug>-stats` counts clicks from the click logs with Athena (workgroup `shortlinks-<slug>-stats`) and writes one totals item per link per day to its own DynamoDB table `shortlinks-<slug>-stats` (separate from the link table). EventBridge Scheduler starts it in your `timeZone`:

| Time | Run | Counts |
| --- | --- | --- |
| 02:15 | full | yesterday and the day before (late log records are picked up here) |
| 08:15, 14:15, 20:15 | short | today so far |

In time zones with daylight saving, a run time that does not exist on the spring-forward day (02:15 in US and central-European zones) is skipped, with no alarm. The next day's full run still recounts the day before; the day two days back keeps its first count, so recount it by hand (below) if you need late records in it.

What counts: requests that got a `302`. A `GET` from a browser is a click. A `HEAD` request, or a user agent that looks like a bot, link preview or HTTP library (search engines, LinkedIn, Slack, WhatsApp, X, Facebook, Telegram, Discord, Skype, Apple, curl, wget, python-requests, headless browsers), is counted separately as bots/previews. Each request is counted once (by CloudFront request id), on the day of its timestamp in your time zone. Countries, referrers and devices break down clicks only.

Totals item: `pk = LINK#<code>`, `sk = DAY#<YYYY-MM-DD>`, with `clicks`, `bots`, `countries`, `referrers` (referrer domain, `-` for none) and `devices` (`mobile`, `tablet`, `desktop`, `other`); each map keeps the top 20 and adds the rest into `other`. Every run recounts its days from the raw logs and overwrites their items, so a failed short run is fixed by the next run; a failed 02:15 run needs the manual recount below. Records that arrive more than about 6 hours after a day ends are not counted. Totals are written only for links that exist and are neither removed nor deleted; each written day also moves the link's `lastClickedOn` (in the link table) forward to that day when it had clicks.

Each link item also keeps `clicks`, its lifetime human clicks: the writer adds the difference between a day's new and previous count in the same transaction as the day item, so recounts never double count. The stats page shows when totals were last written and explains how numbers are counted.

Recount one day by hand (dates up to today; logs are kept 13 months). Start a recount only when no other stats run is in progress (`aws stepfunctions list-executions --status-filter RUNNING ...`): an older run finishing later can overwrite newer totals. After a failed-run email from the 02:15 run, recount both of its days (yesterday and the day before) this way:

```sh
aws stepfunctions start-execution --profile <profile> --region <region> \
  --state-machine-arn arn:aws:states:<region>:<account>:stateMachine:shortlinks-<slug>-stats \
  --input '{"mode":"full","date":"2026-12-01"}'
```

Each Athena query may scan at most 1 GB (the workgroup enforces it); query results are deleted after 7 days. A failed run, or a day with no successful run, emails `alertEmail` (default `adminEmail`).

### Alarms and investigating abuse

Seven alarms email `alertEmail` (default `adminEmail`) through SNS. Confirm the two AWS subscription emails after the first deploy.

- WAF blocked requests of 1000 or more in 5 minutes (topic `shortlinks-<slug>-edge-alerts`, `us-east-1`).
- Redirect Lambda throttles of 10 or more in 5 minutes (topic `shortlinks-<slug>-alerts`).
- A stats run that fails (alarm `shortlinks-<slug>-stats-failed`, topic `shortlinks-<slug>-alerts`).
- No successful stats run in a day, for example a schedule that stopped (alarm `shortlinks-<slug>-stats-stalled`, same topic). It is in alarm right after the first deploy, until the first successful run: expect one email.
- A re-check run that fails (alarm `shortlinks-<slug>-recheck-failed`, topic `shortlinks-<slug>-alerts`).
- SES bounce rate of 4 % or more (alarm `shortlinks-<slug>-mail-bounces`, same topic).
- SES complaint rate of 0.08 % or more (alarm `shortlinks-<slug>-mail-complaints`, same topic).

To see who is behind an attack, turn on logging for the web ACL `shortlinks-<slug>-redirect-acl` in the WAF console (it records client IPs). Investigate, then turn it off and delete the logs. Never rename or replace the web ACL.

### Email (SES)

Mail is sent through Amazon SES from `no-reply@<mailSubdomain>.<domain>` (`mailSubdomain`, default `mail`), so complaints never touch the apex domain's own mail. The deploy creates:

- the SES domain identity `<mailSubdomain>.<domain>` with Easy DKIM (three `*._domainkey.<mailSubdomain>.<domain>` CNAMEs in the hosted zone; the apex MX and SPF records are untouched; default MAIL FROM);
- the configuration set `shortlinks-<slug>-mail`, which suppresses addresses that bounce or complain and publishes bounces, complaints and rejects to EventBridge;
- the alarms `shortlinks-<slug>-mail-bounces` (SES bounce rate of 4 % or more) and `shortlinks-<slug>-mail-complaints` (complaint rate of 0.08 % or more) on the alerts topic.

Emails to people (the invite and "You're in") are HTML with a plain-text twin, in the site's look. The site icon travels inside the email, packed with the HTML it belongs to (`multipart/related`, sent as a raw message, so the app Lambda also has `ses:SendRawEmail` on the mail identity and configuration set), so there are no remote images, no tracking pixels, no rewritten links, and mail apps don't list the icon as an attachment. Every email's sender name is the domain (`"<domain>" <no-reply@<mailSubdomain>.<domain>>`). Admin alerts are plain text and end with "Sent by <domain> to the admin alert address.".

To see the real emails in your own inbox, deploy, then run `pnpm mail:test <address>` (default `success@simulator.amazonses.com`, which delivers nowhere). It sends the invite and "You're in" through SES with your deploy profile, using sample names and a made-up invite link that accepts nothing, and refuses to run when `emailsEnabled` is `false`. Check the result in Gmail, Apple Mail and Outlook on the web.

Emails sent: invites (capped site-wide at `inviteEmailsPerDay`, default 500), "You're in", a daily digest of pending requests to `alertEmail` at `requestDigestHourLocal` (default 9; a count, never the request text), and admin alerts. A hard bounce of a member's invite switches that member's invites off (`invitesOff: bounce`) and tells the admin. Gmail does not report complaints to SES.

Switches, both top-level and `false` by default: with `emailsEnabled: false` the app emails nothing: invites, "You're in", the digest and alerts are not sent, and the Lambda log shows `Notify skipped (emails off)`. CloudWatch alarm emails go through the SNS topic subscribed to `alertEmail` and are sent regardless of `emailsEnabled`, as are the AWS Budgets emails; with `invitesEnabled: false` nobody can send invites. Turn both on only after the setup below and "Before inviting anyone".

Setup:

1. SES production access in `<region>`: `aws sesv2 get-account --profile <profile> --region <region>` must show `"ProductionAccessEnabled": true`; otherwise request it in the SES console.
2. Deploy, then wait until `aws sesv2 get-email-identity --profile <profile> --region <region> --email-identity <mailSubdomain>.<domain>` shows `"VerifiedForSendingStatus": true` and `"DkimAttributes": { "Status": "SUCCESS", "SigningEnabled": true, … }` (minutes, up to 72 hours).
3. Google Postmaster Tools (`https://postmaster.google.com`): add `<mailSubdomain>.<domain>`, add the TXT record Google shows to the hosted zone by hand (Route 53 console), then verify.
4. Confirm the SNS subscription email for the alerts topic if you have not.

### Contact form

The form is off until you add `recaptcha`; `/contact` then shows `contactEmail`.

1. In your Google Cloud project, create a reCAPTCHA Enterprise **score-based** key for `<domain>`.
2. Create an API key restricted to the reCAPTCHA Enterprise API.
3. Store it. Write the key to a file with an editor, never on the command line:

   ```sh
   umask 077
   # edit <file> so it contains {"apiKey":"…"}
   aws secretsmanager create-secret --profile <profile> --region <region> --name shortlinks-<slug>/recaptcha --secret-string file://<file>
   rm <file>
   ```

4. Turn the API on first. The site pages deploy with the stack `shortlinks-<slug>-app`, and `/api/contact` with `shortlinks-<slug>-admin` after it, so a single deploy would publish the form before its API exists. Add `recaptcha` to `config/deploy.json` with `"publishForm": false` and deploy. `/contact` still shows `contactEmail`.
5. Check the API. A POST from the site origin with a made-up token must answer `400` with `not_sent` (a `503` with `paused` means the secret or key is wrong):

   ```sh
   body='{"submissionId":"00000000-0000-4000-8000-000000000000","token":"test","topic":"question","name":"Test","email":"test@example.com","message":"Checking the contact API."}'
   curl -s -w ' %{http_code}\n' -X POST https://app.<domain>/api/contact \
     -H 'origin: https://<domain>' -H 'content-type: application/json' \
     -H "x-amz-content-sha256: $(printf %s "$body" | shasum -a 256 | cut -d' ' -f1)" \
     --data "$body"
   # {"error":"not_sent"} 400
   ```

6. Publish the form: remove `publishForm` from `recaptcha` (or set it to `true`) and deploy again.

Each message passes a hidden honeypot field, the WAF rate rule `contact-rate-limit-per-ip` (`limits.contactRateLimitPer5Min`), a daily budget of reCAPTCHA assessments (`limits.contactAssessmentsPerDay`) and a daily message cap (`limits.contactMessagesPerDay`). When a cap is reached, the form is paused and the site answers 503 with the address in `contactEmail`.

Messages stay in the admin Messages page for `limits.contactMessageDays` (default 90); backups keep deleted items up to 35 days more. With `emailsEnabled`, a notice email goes to `contactEmail` with the sender's address as Reply-To.

### Upgrading an existing deployment

A deployment made before members, link safety and mail existed upgrades in this order. Live links keep working throughout.

1. If the app is still at `admin.<domain>`: rename `subdomains.admin` to `subdomains.app` in `config/deploy.json` if you set it (if you never set `subdomains`, change nothing). Deploy commit `c47b050` first, on its own: it adds a certificate for `app.<domain>` beside the `admin.<domain>` one and moves the app there (same stack, distribution, web ACL, user pool and Lambda). Deploying the current version straight away would replace a certificate in use. If you set `subdomains.admin` to a value other than `admin`, do not deploy it; open an issue. Then open `https://app.<domain>/`, sign in and sign out (sessions are per hostname; `admin.<domain>` stops working, with no redirect).
2. Create the Web Risk secret `shortlinks-<slug>/web-risk` (see "Link safety"). Without it every link check answers 503.
3. Deploy the current version: `pnpm run diff`, then `pnpm run deploy`. If the diff shows a replacement of the user pool, a distribution, a web ACL or a table, stop. The deploy adds the index `gsi1` on the table `shortlinks-<slug>-data` and the custom attribute `hd` on the user pool (it can never be removed). Wait until the index is active:
   `aws dynamodb describe-table --profile <profile> --region <region> --table-name shortlinks-<slug>-data --query 'Table.GlobalSecondaryIndexes[].IndexStatus'` prints `["ACTIVE"]`.
4. If you came from `admin.<domain>`, list its records read-only:
   `aws route53 list-resource-record-sets --profile <profile> --hosted-zone-id <hostedZoneId> --query "ResourceRecordSets[?contains(Name, 'admin.<domain>.')]"`.
   It must print `[]`. CloudFormation can leave a DNS validation CNAME (`_<hash>.admin.<domain>.`); delete any record listed with `aws route53 change-resource-record-sets --profile <profile> --hosted-zone-id <hostedZoneId> --change-batch file://<file>`, where `<file>` holds `{"Changes":[{"Action":"DELETE","ResourceRecordSet":<the record exactly as listed>}]}`.
5. Run `pnpm run migrate:phase6`. It is a dry run: it checks the AWS account, reads the whole table and prints what it would change. Then run `pnpm run migrate:phase6 --apply`. It:
   - creates your member record from `adminEmail` and `adminGoogleSub` (joined on your oldest link's date);
   - gives you every link created by the retired command line script (`seed-script`) or by your earlier sign-in ID;
   - turns "disabled" into "disabled by owner" and adds the index keys, keeping each link's status, so live links keep redirecting and disabled links stay disabled;
   - deletes the daily totals of removed links (their codes stay taken).

   Run `pnpm run migrate:phase6` again: it must print `updates 0` and `stats rows 0`. If the apply run printed conflicts (a link changed while it ran), run the apply again; every write checks the item is unchanged, so re-running is always safe. The script refuses to run once anyone besides you is a member, so run it before anyone joins.
6. Set up mail (see "Email (SES)"), then follow "Before inviting anyone". `emailsEnabled` and `invitesEnabled` are switched on last.
7. Mark the addresses of members who joined before invites to members were refused (also needed after `migrate:phase6`, which creates your member record without it). After deploying, run `pnpm run backfill:member-addr`: a dry run that checks the AWS account, reads every member and prints how many it would mark. Then run `pnpm run backfill:member-addr --apply`. Each member is marked in one transaction, so re-running is always safe; run it again until it prints `to mark 0` on the dry run and no conflicts. `shared` counts addresses that already belong to another member (for example a Workspace address reassigned to a new Google account): the first account to join keeps it, and nothing more is needed.

A deployment made before the `www` redirect, the UTM tags and names and pictures existed also upgrades in two deploys, so the redirect certificate is never replaced while in use. Deploy commit `9648f6f` first, on its own: it adds a certificate for `<domain>` and `www.<domain>` beside the old one and moves the redirect distribution to it. Check `curl -sI https://www.<domain>/` answers 301, then deploy the current version, which deletes the old certificate. Deploying the current version straight away would delete a certificate still in use and fail. Then run the address backfill (step 7 above).

A deployment made before the redesigned app upgrades in two deploys with a backfill between them. Deploying the current version first leaves All links, Blocked people and search empty until the backfill runs.

1. Deploy commit `14b5319` on its own. It adds the index `gsi2` and starts writing search fields. Wait until `aws dynamodb describe-table --profile <profile> --region <region> --table-name shortlinks-<slug>-data --query 'Table.GlobalSecondaryIndexes[].IndexStatus'` prints two `"ACTIVE"`, and check every stack finished: `aws cloudformation describe-stacks --profile <profile> --region <region> --query 'Stacks[].[StackName,StackStatus]'` shows only `UPDATE_COMPLETE` or `CREATE_COMPLETE`. After a rollback, redeploy and rerun the backfill.
2. Run `pnpm run backfill:search`. It is a dry run: it checks the AWS account and prints what it would update. Then run `pnpm run backfill:search --apply`. Repeat the dry run until it prints `to update 0` and `conflicts 0`. The backfill can be re-run: it sets a link's lifetime clicks only when the link has none, so a re-run never changes an existing click count. Run one more dry run right before step 3.
3. Deploy the current version.

A deployment made before the new site exists upgrades with two optional steps. To use your own words and images, create `config/site.json` (see "Your site's content"). Then deploy the current version. To turn on the contact form, follow "Contact form": two deploys, the API first, then the form.

### Before inviting anyone

- Raise the Lambda concurrency limit (Service Quotas, quota `L-B99A9384`, ask for 1,000), then set the reserved concurrencies (`appReservedConcurrency`, `fetcherReservedConcurrency`, `redirectReservedConcurrency`; their sum must fit the limit and be at most 900). A new account's limit is often 10 until AWS approves the increase, so leave them `null` until then.
- Restrict the Web Risk key to the Web Risk API, lower its `SearchUris` per-minute quota (for example 60; Google has no daily quota for it, the app enforces `linkChecksPerDay`) and add a billing budget alert.
- Re-check every active link until it reports done:
  ```sh
  aws lambda invoke --profile <profile> --region <region> --function-name shortlinks-<slug>-recheck --cli-read-timeout 900 --cli-binary-format raw-in-base64-out --payload '{"mode":"all"}' /tmp/recheck-all.json && cat /tmp/recheck-all.json
  ```
  Repeat until it shows `"done":true`.
- Once mail is verified (see "Email (SES)"), set `emailsEnabled` and `invitesEnabled` to `true` and deploy.
- Send a test invite to a second Google account you own and accept it. Sign in with a Google account that is not a test user and check the request form. Only then invite anyone.

### Remove

While the distribution is on a flat-rate plan its web ACL cannot be removed or replaced, so never rename it. To tear down: cancel the plan in the CloudFront console and wait for it to end, then delete the stacks `shortlinks-<slug>-logs`, `shortlinks-<slug>-admin`, `shortlinks-<slug>-app` and `shortlinks-<slug>-edge` in CloudFormation, in that order (cancel the `app.<domain>` distribution's plan too). The DynamoDB table is kept on delete; remove it by hand if you no longer need the links. The click log bucket is kept too; empty and delete it by hand if you no longer need the logs. The daily totals table `shortlinks-<slug>-stats` is also kept on delete; remove it by hand if you no longer need the stats. The Athena query results bucket and stats workgroup are deleted with the app stack. The Cognito user pool `shortlinks-<slug>-users` is kept on delete; delete it by hand, and delete the secret `shortlinks-<slug>/google-oauth` if you no longer need it. Delete the secret `shortlinks-<slug>/web-risk` too if you no longer need it. Delete the secret `shortlinks-<slug>/recaptcha` too if you no longer need it. The SES identity, configuration set and DKIM records go with the app stack; remove the Google Postmaster Tools TXT record from the hosted zone by hand.

## License

[MIT](LICENSE)

Third-party licenses for the app's bundled CSS, icons and QR code library, and for the site's Inter font, Simple Icons and flag-icons, are in
`THIRD_PARTY_NOTICES`.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).
