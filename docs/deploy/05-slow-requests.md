# Step 5: Slow requests

Ask AWS now for SES production access and a higher Lambda concurrency quota, because both can take days.

**Why:** Email to members needs SES production access, and new accounts start with a reduced Lambda concurrency quota. · **Time:** 10 minutes now, then a wait for approval

## Needs
- [Step 3: AWS SSO](03-aws-sso.md)

## Do
1. Pick the `region` you will deploy to; step 7 records it. Check whether SES already has production access in `<region>`.
   ```sh
   aws sesv2 get-account --profile <profile> --region <region>
   ```
2. If `ProductionAccessEnabled` is `false`, open the SES console in `<region>` and request production access.
3. Open Service Quotas in `<region>`, then **AWS services**, then **AWS Lambda**.
4. Find **Concurrent executions** (quota code `L-B99A9384`). Request an increase to 1,000.
5. Carry on with the other steps while AWS decides.
6. Leave the three reserved concurrency values in `config/deploy.json` as `null` until the quota is approved. [Step 17](17-reserved-concurrency.md) sets them.

## Check
- `aws sesv2 get-account --profile <profile> --region <region>` → `"ProductionAccessEnabled": true`
- `aws service-quotas get-service-quota --profile <profile> --region <region> --service-code lambda --quota-code L-B99A9384` → `Quota.Value` of `1000.0`

## If it fails
- A new account keeps its reduced quota until AWS approves the request. Leave the reserved values `null` until then.

---
← [Step 4](04-domain.md) · [Step 6](06-google-cloud.md) →
