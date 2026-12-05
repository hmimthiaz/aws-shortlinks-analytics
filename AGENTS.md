# aws-shortlinks-analytics — agent instructions

Invite-only URL shortener with custom click analytics that anyone can deploy to their own AWS
account and domain (CloudFront, Lambda, DynamoDB, Cognito with Google sign-in, Firehose,
Step Functions, Athena). Open source (MIT).

## Rules

- AWS only; TypeScript; AWS CDK; one-command deploy into any AWS account.
- Nothing deployment-specific in code: domain, region, admin email and limits come from config.
- Public repo: no secrets, account IDs, emails or personal values in git. Secrets in AWS Secrets
  Manager; account values in an ignored config file with a committed example.
- Free tools only; no paid auth services.
- Days and schedules use the configured IANA time zone (the example uses `Asia/Dubai`).
- No IP addresses stored; referrer domain only.
- Outbound requests to users' URLs only through the fetcher Lambda (no AWS permissions, public addresses only); the one exception is the MCP Lambda fetching an app's client metadata document under the same public-address rules, with the fetcher's shared code; Web Risk use stays under config's daily limits.
- Renames never change deployed identity: `test/stack-identity.test.ts` pins every stack's logical IDs and physical names; list a planned change in its `PLANNED_CHANGES` (a deliberate removal in `PLANNED_REMOVALS`); re-record its fixture (`UPDATE_STACK_IDENTITY=1`) only right after a release whose `pnpm run diff` against production is empty.
- Person records (members, requests, blocks, invites) are keyed on the Google account ID from the ID token, never the Cognito sub.
- Every member route checks ownership on the server; another member's link, stats or invite answers 404, never 403.
- Limits on unauthenticated or token-bearing requests go in this order: check the request is real with reads only (shape, then the item exists and is owned), then count against limits, then write or consume; an outbound fetch is counted before it is made. A forged request costs one read and no write; a refused request leaves real codes and grants usable. Revoking never counts against a limit.
- When behaviour, configuration or deployment steps change, update the page in `docs/` and add a line under Unreleased in `CHANGELOG.md`; a new setting also goes in `config/deploy.example.json` (or `config/site.example.json`) and `docs/configuration.md` (or `docs/site-content.md`).

## Commands

- `pnpm run gate`: typecheck, lint, knip, tests with a coverage floor and a synth with `test/fixtures/deploy.json`. Run before finishing.
- Agents never run `pnpm run deploy`, `pnpm run diff`, `pnpm run bootstrap` or any AWS write; deployers do.
- Physical names come from `lib/naming.ts`; config shape from `config/schema.ts`.
- Synth runs cdk-nag (AwsSolutions) and fails on findings; acknowledge an exception next to its resource (`lib/nag.ts`) with a one-sentence reason.
