# aws-shortlinks-analytics

An invite-only URL shortener with click analytics, deployed to your own AWS account with your own
domain. [dxb.io](https://dxb.io) runs on it.

> **Work in progress.** The infrastructure foundation deploys; redirects, stats and the admin site are being built.

## What it does

- Short links on your domain (`your.domain/<code>`) with fast, cached redirects.
- Sign in with Google; only users you approve can create links.
- Per-link click stats: clicks, countries, referrer domains and devices. Bots and link previews are
  counted separately.
- Links checked against Google Safe Browsing when created and re-checked while in use.
- Built to keep the AWS bill predictable during traffic spikes.

## Stack

TypeScript, AWS CDK. CloudFront, Lambda, DynamoDB, Cognito (Google sign-in), Kinesis Data
Firehose, S3, Step Functions, Athena. Google Safe Browsing for link checks.

## Privacy

No IP addresses are stored. Only the referrer's domain is kept, never the full URL.

## Deploy your own (work in progress)

### Prerequisites

- An AWS account that is **not** on the AWS Free Tier plan.
- A domain whose Route 53 public hosted zone is in that account.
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
| `region` | Region for everything except CloudFront's certificate and WAF, which are always in `us-east-1`. |
| `domain` | Your domain, for example `example.com`. |
| `hostedZoneId` | Route 53 hosted zone ID (Route 53 > Hosted zones). |
| `adminEmail` | Receives budget alerts. |
| `timeZone` | IANA name. Days and schedules use it. Pick it before the first deploy; changing it later splits daily stats. |
| `limits.linksPerUserPerDay` | Links each user can create per day. |
| `limits.redirectReservedConcurrency` | `null` until your account's Lambda concurrency limit is above 150. New accounts often start at 10. |
| `limits.monthlyBudgetUsd` | Monthly budget for the alert. |
| `limits.wafRateLimitPer5Min` | WAF rate limit per 5 minutes. |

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

A TLS certificate and WAF web ACL in `us-east-1`, and a monthly AWS Budgets alert emailed to `adminEmail`.

## License

[MIT](LICENSE)
