# Costs

What the stack costs each month: fixed charges, per-use charges, the free tiers it relies on, and a sample month.

Prices checked: 2026-12-04. Prices are for US East (N. Virginia) and vary by region. Check each vendor's pricing page before you deploy.

## Fixed monthly

| Part | What you pay | Notes |
| --- | --- | --- |
| CloudFront, redirect distribution (`example.com`) | $15.00 (Pro flat-rate plan) | Pro, or pay-as-you-go. The Free plan has no access logs, which click analytics read. See [CloudFront plans](14-cloudfront-plans.md). |
| CloudFront, app distribution (`app.example.com`) | $0 (Free plan), $15.00 (Pro), or per use (pay-as-you-go) | Chosen in the CloudFront console; `appPricingPlan` (`free`, `pro` or `payAsYouGo`) must match. |
| AWS WAF, both web ACLs | $0 on a flat-rate plan | Flat-rate plans include the web ACL. Rule limit: Free 5, Pro 25. |
| AWS WAF, app web ACL on pay-as-you-go | $5.00 per web ACL + $1.00 per rule | 1 rule, or 2 with the contact form rule. Requests add $0.60 per 1M. From 1 February 2027: $0.01 an hour per protected resource (about $7.30) replaces the web ACL and rule charges. |
| Secrets Manager | $0.40 per secret | 3 secrets always: `google-oauth`, `web-risk`, `address-key`. `recaptcha` adds a fourth. |
| Route 53 hosted zone | $0 when attached to a flat-rate plan, otherwise $0.50 | Attach the zone in the distribution's **Manage Plan** section. The plan allows 50 records on Free, 100 on Pro. |
| CloudFront, MCP distribution (`mcp.example.com`, only with `mcpEnabled`) | $0 (Free plan) or $15.00 (Pro) | `mcpPricingPlan` (`free` or `pro`); never pay-as-you-go. Pro adds the edge key check. See [Step 21](21-mcp.md). |
| Secrets Manager, MCP | $0.80 | Two more secrets with MCP on: `mcp-origin` and `mcp-token`. |
| CloudWatch alarms | $0 | 7 standard alarms, inside the 10 free. $0.10 each after that. |
| AWS Budgets | $0 | Budget alerts are free. The stack adds no budget actions. |

## Per use

| Part | Price | What drives it |
| --- | --- | --- |
| Lambda (Arm) | $0.20 per 1M requests, $0.0000133334 per GB-second | Every redirect, app call, link check and stats step. Functions use 256 or 512 MB. |
| DynamoDB on-demand | $0.625 per 1M write units, $0.125 per 1M read units, $0.25 per GB-month | Two tables: data and stats totals. |
| DynamoDB point-in-time recovery | $0.20 per GB-month | On for both tables. Billed on table size. |
| Data Firehose ingestion | $0.029 per GB, each record rounded up to 5 KB | Redirect access logs on their way to S3. |
| Data Firehose Parquet conversion | $0.018 per GB | Converts access logs to Parquet for Athena. |
| S3 Standard | $0.023 per GB-month | Access logs (kept 396 days), site files, Athena results (kept 7 days). |
| Athena | $5.00 per TB scanned, 10 MB minimum per query | 5 stats queries a day. The workgroup stops any query over 1 GiB. |
| Step Functions | $0.000025 per state transition | 4 stats runs a day. |
| CloudWatch Logs | $0.50 per GB ingested | Lambda and job logs. Redirect access logs are included in the flat-rate plan. |
| CloudWatch Logs, app access logs | $0.50 per GB | App on Pro: included. On pay-as-you-go: billed. On Free: no access logs. |
| Secrets Manager API calls | $0.05 per 10,000 calls | Reading secrets at run time. |
| Cognito user pool (Lite) | $0 up to 10,000 monthly active users | Members who sign in. |
| SES | $0.10 per 1,000 emails (à la carte pricing) | Invites, digests and contact form mail. See the SES note below. |
| Route 53 queries | $0.40 per 1M queries | Alias queries to CloudFront are free. An attached zone adds a free allowance: 1M other queries on Free, 5M on Pro. |
| MCP counter table | about $1.00 to $1.50 a day at its write ceiling, normally cents | Writes capped by `mcpTableMaxWritesPerSecond`. Only with `mcpEnabled`. |
| MCP Lambda | Lambda prices above | Bounded in rate by `mcpReservedConcurrency`; tool calls also by the daily caps (`limits.mcpCallsPerDay`, 20,000 on Free, 50,000 on Pro, by default). OAuth, metadata and refused requests are limited only by WAF (through CloudFront) and concurrency; the invocations alarm reports floods. |
| Google Web Risk | $0 up to 100,000 calls a month, then $0.50 per 1,000 | Link checks. The config caps them inside the free tier. |
| reCAPTCHA | $0 up to 10,000 assessments a month | Contact form, when `recaptcha` is set. |

- SES: from 21 July 2026, accounts and regions with no SES use since 1 June 2025 start on the Essentials plan, $0.16 per 1,000.
- You can switch from Essentials to à la carte pricing at any time.
- reCAPTCHA past 10,000 assessments a month: $8.00 flat fee up to 100,000, on the Premium tier with a billing account.

## Free tiers this relies on

| Free tier | Amount each month | Kept inside by |
| --- | --- | --- |
| CloudFront Pro allowance | 10M requests, 50 TB data transfer, 50 GB S3 storage credit | No overage charges on flat-rate plans. AWS may slow delivery after sustained excess. |
| CloudFront Free allowance | 1M requests, 100 GB data transfer, 5 GB S3 storage credit | App distribution traffic only. |
| Lambda | 1M requests, 400,000 GB-seconds | Low traffic. `limits.redirectReservedConcurrency` caps a flood's rate, not the monthly total; see [Reserved concurrency](17-reserved-concurrency.md). |
| DynamoDB storage | 25 GB | Small items: links, members, daily totals. |
| Step Functions | 4,000 state transitions | About 560 a month from the stats runs. |
| CloudWatch Logs | 5 GB ingestion, storage and queries | Log groups keep one month, the redirect access log group one day. |
| CloudWatch alarms | 10 standard alarms | The stack creates 7. |
| Cognito Lite | 10,000 monthly active users | Members only. |
| Google Web Risk | 100,000 lookups | `limits.linkChecksPerDay` × 31 must be at most 100,000, or the config is refused. |
| reCAPTCHA | 10,000 assessments | `limits.contactAssessmentsPerDay`: the default 200 a day stays inside. Above 322 a day it may not. |

## Sample month

Assumes 10,000 clicks, 20 members, 100 links, 200 emails, one region, the app on the Free plan, and the hosted zone attached to the redirect plan.

### Fixed

| Part | Cost |
| --- | --- |
| CloudFront Pro, redirect distribution | $15.00 |
| CloudFront Free, app distribution | $0.00 |
| Secrets Manager, 3 secrets | $1.20 |
| Route 53 hosted zone (attached) | $0.00 |
| **Fixed total** | **$16.20** |

- With the contact form on, the `recaptcha` secret adds $0.40.
- With the app on Pro, add $15.00.

### Per use

| Part | Usage (estimate) | Before free tiers | After free tiers |
| --- | --- | --- | --- |
| Lambda | 15,000 requests, 100 ms average at 256 MB | $0.01 | $0.00 |
| DynamoDB | about 20,000 reads, 2,000 writes, under 1 GB stored | $0.01 | $0.01 |
| Data Firehose | under 0.1 GB of access logs | under $0.01 | under $0.01 |
| S3 | under 1 GB | $0.02 | $0.00 (Pro S3 credit) |
| Athena | 155 queries at the 10 MB minimum | $0.01 | $0.01 |
| Step Functions | about 560 transitions | $0.01 | $0.00 |
| Cognito | 20 monthly active users | $0.00 | $0.00 |
| SES | 200 emails | $0.02 | $0.02 |
| Web Risk | a few hundred lookups | $0.00 | $0.00 |
| **Per-use total** | | **about $0.09** | **about $0.05** |

- Total for the sample month: about $16.25.
- Fixed charges dominate. At the sample's traffic, clicks add cents.

## Ways to keep it low

- Keep the app distribution on the Free plan unless you need its access logs.
- Attach the Route 53 hosted zone to the redirect distribution's plan.
- Set `limits.redirectReservedConcurrency` to cap Lambda during a traffic flood. See [Reserved concurrency](17-reserved-concurrency.md).
- Set `limits.monthlyBudgetUsd` (default 30). Alerts go out above 80% actual and 100% forecast spend.
- The budget only sends alerts. It does not stop spending.
- Leave `recaptcha` unset if you do not need the contact form. That saves one secret.
- Choose SES à la carte pricing instead of the Essentials plan if your account was placed on it.
- Keep `limits.contactAssessmentsPerDay` at or below 322 to stay in the reCAPTCHA free tier.
- See [Configuration](../configuration.md#limits) for every limit.

---
← [Step 1](01-prerequisites.md) · [Step 3](03-aws-sso.md) →
