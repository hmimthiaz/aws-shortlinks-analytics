# Step 11: Bootstrap

Prepare the AWS account for CDK in both regions the stacks use.

**Why:** CDK needs its bootstrap resources in each region before it can deploy there. · **Time:** 5 to 10 minutes

## Needs
- [Step 9: Install](09-install.md)

## Do
1. Bootstrap. The script reads the profile and account from `config/deploy.json` and checks the account with STS first.
   ```sh
   pnpm run bootstrap
   ```
   It covers your `region` and `us-east-1`, the two regions of the stacks.

## Check
- `pnpm run bootstrap` → ends with each environment shown as bootstrapped, and exits with status 0.

## If it fails
- `Do not pass --profile`: remove it; the profile comes only from `awsProfile`.
- `Do not pass aws:// environments to bootstrap`: remove them; the account and regions come from `config/deploy.json`.
- `AWS credentials are for account …, but … expects …`: `awsProfile` points at another account. Fix `awsProfile` or `expectedAccountId`.
- `Both AWS_ACCESS_KEY_ID and a profile are set`: unset one of them.
- `AWS_DEFAULT_PROFILE is set and differs from AWS_PROFILE`: unset `AWS_DEFAULT_PROFILE`, or set `awsProfile`.
- An expired SSO session: sign in again with `aws sso login --profile <profile>`; see [Step 3](03-aws-sso.md).

---
← [Step 10: Secrets](10-secrets.md) · [Step 12: First deploy](12-first-deploy.md) →
