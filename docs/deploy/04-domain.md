# Step 4: Domain

Prepare the Route 53 hosted zone so the first deploy can create its own DNS records.

**Why:** CloudFormation cannot take over a record that already exists, so the deploy fails and rolls back. · **Time:** about 10 minutes

## Needs
- [Step 3: AWS SSO](03-aws-sso.md)

## Do
1. Open Route 53, then **Hosted zones**, and open the zone for `<domain>`. Copy its zone ID.
   Check that your registrar lists this zone's four name servers. Otherwise certificate validation never finishes.
2. Keep the ID for [Step 7](07-deploy-json.md):

   | `config/deploy.json` key | Value |
   | --- | --- |
   | `hostedZoneId` | The zone ID from step 1 |

3. Make sure the apex `<domain>` has no A or AAAA record. Delete any that exist.
4. With `redirectWww` true (the default), `www.<domain>` must have no record. List it.
   ```sh
   aws route53 list-resource-record-sets --profile <profile> --hosted-zone-id <hostedZoneId> --query "ResourceRecordSets[?Name=='www.<domain>.']"
   ```
5. Delete any A, AAAA or CNAME record that step 4 prints. Keep other types.
6. Check `app.<domain>` and `auth.<domain>` the same way, or the labels you will set in `subdomains`. The deploy creates records at both names.
7. Leave the apex mail records (MX, TXT) alone; the deploy does not touch them.

## Check
- The command in step 4 → no A, AAAA or CNAME record, for `www`, `app` and `auth`

## If it fails
- An A, AAAA or CNAME record already at the apex, `www`, `app` or `auth` makes the deploy fail and roll back. Delete the record, then deploy again.
- `domain` must be the bare domain, never `www.<domain>`.

---
← [Step 3](03-aws-sso.md) · [Step 5](05-slow-requests.md) →
