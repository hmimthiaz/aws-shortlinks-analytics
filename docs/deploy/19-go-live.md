# Step 19: Go live

Create one test link and check that redirects, errors and the re-check job behave as expected.

**Why:** Confirms the public site works before anyone else uses it · **Time:** 10 minutes

## Needs
- [Step 10: Secrets](10-secrets.md), for the `web-risk` secret
- [Step 13: Admin sign-in](13-admin-sign-in.md)

## Do
1. Sign in at `https://app.<domain>` as the admin. Create a link with the custom code `smoke1` that points to any page you own.
   Codes are never reused, so pick a new code for each test.
   To check the blocked list, sign in as a member (not the admin) and try a code from your list. It must answer "This code isn't available."
2. Check the redirect. The first command shows the redirect response.
   ```sh
   curl -sI https://<domain>/smoke1
   ```
3. Check the other cases in the table below.
4. Re-check all links. Run this again until the output contains `"done":true`.
   ```sh
   aws lambda invoke --profile <profile> --region <region> \
     --function-name shortlinks-<slug>-recheck \
     --cli-read-timeout 900 --cli-binary-format raw-in-base64-out \
     --payload '{"mode":"all"}' /dev/stdout
   ```

## Check
| Command | Expected |
| --- | --- |
| `curl -sI https://<domain>/smoke1` | `302` with a `location` header |
| `curl -sI https://<domain>/SMOKE1` | `302`, same destination (codes ignore case) |
| `curl -sI https://<domain>/no-such-link` | `404` |
| `curl -sI https://<domain>/` | `200` (the public site) |
| `curl -sI "https://<domain>/smoke1?utm_source=test&x=1"` | `302`, `location` carries `utm_source=test` but not `x=1` |
| `curl -sI https://www.<domain>/smoke1` | `301` to `https://<domain>/smoke1` |

- The UTM row applies when `passUtmTags` is `true`. The `www` row applies when `redirectWww` is `true`.
- The UTM tag is added only if the destination does not already set it, is not a signed URL, and the value is plain text.
- The re-check output contains `"done":true`. A run that checked links prints `false`; repeat until one finds nothing left.
- `"stopped":"daily_limit"` means the daily share is used: repeat the next day. With `"web_risk"`, check the key first.
- A run can take up to 15 minutes, hence `--cli-read-timeout 900`. See [operations](../operations.md) for what the job does.
- The join-request form appears only when `invitesEnabled` is on. [Step 20](20-invites-on.md) checks it.

---
← [Step 18](18-contact-form.md) · [Step 20](20-invites-on.md) →
