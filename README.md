# aws-shortlinks-analytics

An invite-only URL shortener with click analytics, deployed to your own AWS account with your own
domain. [dxb.io](https://dxb.io) runs on it.

## Works today

- Short links on your domain (`your.domain/<code>`) with cached 302 redirects.
- Links added from the command line with `pnpm run link:put`.
- A styled website and 404/410 pages, served from S3.
- A WAF rate limit and a monthly budget alert.
- No visitor IP addresses stored.
- Click logs: requests to your domain land in S3 as Parquet, usually within 15–30 minutes, queryable with Athena.
- Email alarms when the WAF blocks a flood or the redirect Lambda is throttled.

## Planned

- Sign in with Google; only invited users can create links.
- An admin site for managing links.
- Per-link click stats counted from the click logs (Step Functions, Athena).
- Links checked against Google Safe Browsing.
- Report and contact forms.

## Cost

The CloudFront flat-rate plan caps CloudFront and WAF costs. Lambda and DynamoDB still bill per
request. The budget only sends alerts; it does not stop spending. Reserved concurrency caps Lambda
once you set it (see `limits.redirectReservedConcurrency`). Click logs add Firehose (per GB ingested and converted), S3 storage and the Athena queries you run; CloudWatch Logs ingestion of the access logs is included in the flat-rate plan (about $0.50/GB without it).

## Stack

TypeScript, AWS CDK. CloudFront, Lambda, DynamoDB, Cognito (Google sign-in), Kinesis Data
Firehose, S3, Step Functions, Athena. Google Safe Browsing for link checks.

## Privacy

No visitor IP addresses are stored. Only the referrer's domain is kept, never the full URL. Raw click logs keep the time, path, status, country, referrer domain, user agent and CloudFront request id for 13 months; no visitor IP address, query string or cookies.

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
| `hostedZoneId` | Route 53 hosted zone ID (Route 53 > Hosted zones). |
| `adminEmail` | Receives budget alerts. |
| `timeZone` | IANA name. Days and schedules use it. Pick it before the first deploy; changing it later splits daily stats. |
| `limits.linksPerUserPerDay` | Links each user can create per day. |
| `limits.redirectReservedConcurrency` | `null` until your account's Lambda concurrency limit is above 150. New accounts often start at 10. |
| `limits.monthlyBudgetUsd` | Monthly budget for the alert. |
| `limits.wafRateLimitPer5Min` | WAF limit: requests per IP per 5 minutes. |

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

This checks the account first. Preview changes with `pnpm run diff`.

### What the deploy creates today

A TLS certificate and WAF web ACL in `us-east-1`; a DynamoDB table (kept if the stack is deleted); a private S3 bucket for the website; the redirect Lambda; a CloudFront distribution for your domain with DNS records; a monthly AWS Budgets alert; a third stack in `us-east-1` that sends CloudFront access logs to a one-day log group and on to a Firehose stream, which writes Parquet files to a private S3 bucket (kept if the stack is deleted) with a Glue table for Athena.

### Website

The public pages live in `site/` (`index.html`, `404.html`, `link-disabled.html`, `link-removed.html`, `assets/`). Placeholders in them are filled in at deploy time:

| Placeholder | Becomes | Example |
| --- | --- | --- |
| `{{SITE_NAME}}` | Your domain | `example.com` |
| `{{SITE_LABEL}}` | The domain before the last dot | `example` |
| `{{SITE_TLD}}` | The last dot and what follows | `.com` |

Edit them and run `pnpm run deploy`; the deploy uploads them and clears the CloudFront cache. They are served at `/` and `/site/...`; every other path is a short link. The home, 404 and 410 pages are served by the redirect Lambda, which caches them, so they can take up to 5 minutes to show your changes.

### Flat-rate CloudFront plan

After the first deploy, open CloudFront in the console, select the distribution for your domain, and subscribe it to the **Pro** plan ($15/month, no overage charges). Without it the stack still works on pay-as-you-go pricing (CloudFront requests, WAF and the referrer function are then billed per use). The stack uses only AWS-managed cache, origin request and response headers policies because the Pro plan does not allow custom ones; keep it that way.

### Check redirects

```sh
pnpm run link:put smoke1 https://example.org   # use a new code each time: codes are never reused
curl -sI https://example.com/smoke1     # HTTP/2 302, location: https://example.org/
curl -sI https://example.com/SMOKE1     # same: codes are case-insensitive
curl -sI https://example.com/nope123    # HTTP/2 404
curl -sI https://example.com/           # HTTP/2 200 (landing page)
```

Redirects are cached for up to 60 seconds, so a disabled link can keep working for up to a minute.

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

Athena needs a query result location: set one for the primary workgroup in the Athena console before your first query.

### Alarms and investigating abuse

Two alarms email `adminEmail` through SNS. Confirm the two AWS subscription emails after the first deploy.

- WAF blocked requests of 1000 or more in 5 minutes (topic `shortlinks-<slug>-edge-alerts`, `us-east-1`).
- Redirect Lambda throttles of 10 or more in 5 minutes (topic `shortlinks-<slug>-alerts`).

To see who is behind an attack, turn on logging for the web ACL `shortlinks-<slug>-redirect-acl` in the WAF console (it records client IPs). Investigate, then turn it off and delete the logs. Never rename or replace the web ACL.

### Remove

While the distribution is on a flat-rate plan its web ACL cannot be removed or replaced, so never rename it. To tear down: cancel the plan in the CloudFront console and wait for it to end, then delete the logs, app and edge stacks in CloudFormation, in that order. The DynamoDB table is kept on delete; remove it by hand if you no longer need the links. The click log bucket is kept too; empty and delete it by hand if you no longer need the logs.

## License

[MIT](LICENSE)
