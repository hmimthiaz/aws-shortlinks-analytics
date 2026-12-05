# Remove everything

Tear the deployment down and know what stays behind.

## Do
1. Cancel any CloudFront flat-rate plans on the site's distributions first.
   While a plan is active, its distribution cannot be deleted and its web ACL cannot be removed.
   A paid plan ends with its billing cycle; a Free plan ends at once. Wait for the plan to end.
   This includes the `mcp.example.com` distribution if MCP was on. Cancel its plan, wait until the cancellation has taken effect, then delete the stacks promptly: from that point the distribution runs pay-as-you-go. See [Deleting a distribution with a pricing plan](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html).
2. Delete the stacks in this order, each in its own region.

   | Order | Stack | Region |
   | --- | --- | --- |
   | 1 | `shortlinks-<slug>-logs` | `us-east-1` |
   | 2 | `shortlinks-<slug>-admin` | your `region` |
   | 3 | `shortlinks-<slug>-mcp` (only if MCP was on) | your `region` |
   | 4 | `shortlinks-<slug>-mcp-edge` (only if MCP was on) | `us-east-1` |
   | 5 | `shortlinks-<slug>-app` | your `region` |
   | 6 | `shortlinks-<slug>-edge` | `us-east-1` |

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
- With MCP on, the `shortlinks-<slug>/mcp-origin` and `shortlinks-<slug>/mcp-token` secrets are yours too. Delete them by hand.
- With MCP on and `mcpPricingPlan: "pro"`, the KeyValueStore `shortlinks-<slug>-mcp-keys` goes with the Mcp stack. Confirm it is gone in the CloudFront console.
- The Postmaster Tools TXT record in your hosted zone is yours too. Remove it by hand.
- The Athena results bucket, the workgroup, the SES identity, its configuration set and DKIM records go with the app stack.
- The hosted zone and the CDK bootstrap stacks are not part of the deployment. Keep or delete them yourself.

---
← [Step 20](20-invites-on.md) · [Guide overview](README.md)
