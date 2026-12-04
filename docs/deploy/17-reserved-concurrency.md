# Step 17: Reserved concurrency

Reserve Lambda capacity for the redirect, app and fetcher functions once AWS has raised your concurrency quota.

**Why:** a reserved share keeps one busy function from using up the capacity the others need. · **Time:** 5 minutes, plus the deploy

## Needs
- [Step 5: Slow requests](05-slow-requests.md) (the quota increase must be approved)
- [Step 12: First deploy](12-first-deploy.md)

## Do
1. Pick values for the three settings below. Each is `null` (no reservation) or a whole number of at least 1.

   | Setting in `limits` | Function |
   | --- | --- |
   | `redirectReservedConcurrency` | Redirects |
   | `appReservedConcurrency` | App and API |
   | `fetcherReservedConcurrency` | Link checks |

2. Keep the sum of the values you set at 900 or less. AWS keeps the other 100 unreserved, and the config is rejected if the sum is higher.
3. Set the values inside the existing `limits` block of `config/deploy.json`, for example:

   ```json
   "redirectReservedConcurrency": 600,
   "appReservedConcurrency": 200,
   "fetcherReservedConcurrency": 50
   ```

4. Deploy again:

   ```sh
   pnpm run deploy
   ```

See [Configuration](../configuration.md) for every limit.

## Check
- `pnpm run deploy` → finishes without a validation error
- `aws lambda get-account-settings --profile <profile> --region <region>` → `AccountLimit.ConcurrentExecutions` shows the raised quota
- `aws lambda get-function-concurrency --profile <profile> --region <region> --function-name shortlinks-<slug>-redirect` → `ReservedConcurrentExecutions` is the value you set

## If it fails
- The config is rejected with "reserved concurrency (app + fetcher + redirect) must add up to at most 900": lower the values.
- The deploy fails because the account limit is below the reserved total: the quota is not raised yet, so finish [Step 5](05-slow-requests.md) first.

---
← [Step 16](16-email.md) · [Step 18](18-contact-form.md) →
