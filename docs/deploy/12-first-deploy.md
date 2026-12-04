# Step 12: First deploy

Deploy all four stacks: the edge resources, the short links, the app site, and the logs.

**Why:** creates every resource, DNS record, and certificate the site needs. · **Time:** 30 to 60 minutes

## Needs
- [Step 10: Secrets](10-secrets.md)
- [Step 11: Bootstrap](11-bootstrap.md)

## Do
1. Preview the changes. Optional, and safe to repeat.
   ```sh
   pnpm run diff
   ```
2. Deploy. It loads `config/deploy.json` (or the file in `SHORTLINKS_CONFIG`), checks the account, then deploys every stack.
   ```sh
   pnpm run deploy
   ```

| Stack | Region |
| --- | --- |
| `shortlinks-<slug>-edge` | `us-east-1` |
| `shortlinks-<slug>-app` | your `region` |
| `shortlinks-<slug>-admin` (the app site) | your `region` |
| `shortlinks-<slug>-logs` | `us-east-1` |

- The stacks create the DNS records and certificates in your hosted zone.
- The new `auth.<domain>` sign-in domain can take up to an hour to work.
- Re-running `pnpm run deploy` is safe. If it stops part way, run it again.

## Check
- `pnpm run deploy` → exits with status 0.
- Open `https://app.<domain>/` → the sign-in page shows **Sign in with Google**.

## If it fails
- The Google provider fails to create: `shortlinks-<slug>/google-oauth` is missing, in another region, or lacks `clientId` or `clientSecret`. See [Step 10](10-secrets.md).
- An account or credentials error: see [Step 11](11-bootstrap.md#if-it-fails).
- `Stack slug … is too long for AWS resource names`: your domain makes a long default slug. Set a shorter `stackSlug` in `config/deploy.json`.

---
← [Step 11: Bootstrap](11-bootstrap.md) · [Step 13: Admin sign-in](13-admin-sign-in.md) →
