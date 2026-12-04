# Remove everything

Tear the deployment down and know what stays behind.

## Do
1. Cancel any CloudFront flat-rate plans on the site's distributions first.
   While a plan is active, its distribution cannot be deleted and its web ACL cannot be removed.
   A paid plan ends with its billing cycle; a Free plan ends at once. Wait for the plan to end.
2. Delete the stacks in this order, each in its own region.

   | Order | Stack | Region |
   | --- | --- | --- |
   | 1 | `shortlinks-<slug>-logs` | `us-east-1` |
   | 2 | `shortlinks-<slug>-admin` | your `region` |
   | 3 | `shortlinks-<slug>-app` | your `region` |
   | 4 | `shortlinks-<slug>-edge` | `us-east-1` |

   ```sh
   aws cloudformation delete-stack --profile <profile> --region us-east-1 \
     --stack-name shortlinks-<slug>-logs
   ```
   Wait for each stack to finish before deleting the next. Repeat for the other names and regions.

## Kept on delete
These resources use `RETAIN_ON_UPDATE_OR_DELETE`. Deleting the stacks leaves them in your account.

| Resource | Where defined |
| --- | --- |
| Data table | `lib/app-stack.ts` |
| Stats table | `lib/stats-store.ts` |
| Click log bucket | `lib/access-log-store.ts` |
| Cognito user pool `shortlinks-<slug>-users` | `lib/app-cognito.ts` |
| Address-key secret, `shortlinks-<slug>/address-key` | `lib/app-site-stack.ts` |

- Delete them by hand if you want them gone. Tables and the bucket hold member and click data. Empty the bucket first.
- The Google, Web Risk and reCAPTCHA secrets are ones you created. Delete them if you no longer need them.
- The Postmaster Tools TXT record in your hosted zone is yours too. Remove it by hand.
- The Athena results bucket, the workgroup, the SES identity, its configuration set and DKIM records go with the app stack.
- The hosted zone and the CDK bootstrap stacks are not part of the deployment. Keep or delete them yourself.

---
← [Step 20](20-invites-on.md) · [Guide overview](README.md)
