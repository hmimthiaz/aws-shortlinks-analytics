# Step 9: Install

Install the dependencies, check both config files, and run the local gate.

**Why:** catches a broken checkout or a bad config before anything touches AWS. · **Time:** 10 minutes

## Needs
- [Step 7: deploy.json](07-deploy-json.md)
- [Step 8: site.json](08-site-json.md)
- [Step 8b: Blocked codes](08b-blocked-codes.md)

## Do
1. Install the dependencies (Node 24 or later).
   ```sh
   pnpm install
   ```
2. Check that `config/deploy.json`, `config/site.json` and `config/blocked-codes.json` load. Errors name the field and the problem.
   ```sh
   pnpm exec tsx -e "import { loadConfig } from './config/load.ts'; import { loadSiteContent } from './config/site-load.ts'; import { blockedCodesPath, loadBlockedCodes } from './config/blocked-codes-load.ts'; loadConfig(); loadSiteContent(); loadBlockedCodes(blockedCodesPath()); console.log('config ok')"
   ```
3. Run the gate: typecheck, lint, knip, tests, and synth against test fixtures. It needs no AWS access.
   ```sh
   pnpm run gate
   ```

## Check
- The config check → prints `config ok`.
- `pnpm run gate` → exits with status 0.

## If it fails
- `Cannot read deploy config`: copy `config/deploy.example.json` to `config/deploy.json` and fill it in.
- A line such as `adminGoogleSub: must be your Google account ID`: fix that field; see [Configuration](../configuration.md).

---
← [Step 8b: Blocked codes](08b-blocked-codes.md) · [Step 10: Secrets](10-secrets.md) →
