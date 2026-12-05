# Step 14: CloudFront plans

Subscribe both CloudFront distributions to a plan that fits what each one does.

**Why:** the redirect distribution needs access logs for click analytics, and the Free plan does not include them · **Time:** 5 minutes

## Needs
- [Step 12: First deploy](12-first-deploy.md)

## Do
1. Open CloudFront in the AWS console and select the distribution for `example.com`.
2. Subscribe it to the **Pro** plan.
3. Select the distribution for `app.example.com` and pick a plan from the table below.
4. If you chose Pro or pay-as-you-go for the app, set `appPricingPlan` in `config/deploy.json` to match.
5. If you changed `appPricingPlan`, deploy again so the app access logs are switched on.

```sh
pnpm run deploy
```

| Distribution | Plan | `appPricingPlan` |
| --- | --- | --- |
| `example.com` (redirects) | Pro | not used |
| `app.example.com` | Free | `free` (default) |
| `app.example.com` | Pro | `pro` |
| `app.example.com` | Pay-as-you-go | `payAsYouGo` |
| `mcp.example.com` (MCP, optional) | Free or Pro | `mcpPricingPlan`: `free` or `pro` |

- Redirect distribution: never the Free plan. It does not include the access logs that click analytics read.
- Redirect distribution on pay-as-you-go works, but CloudFront, WAF and the referrer function are billed per use.
- MCP distribution (only with `mcpEnabled`): never pay-as-you-go, it has no bill ceiling. Pro is needed for the KeyValueStore edge check. See [Step 21](21-mcp.md).
- App distribution on Free has no access logs.
- On Pro or pay-as-you-go, they go to the log group `/aws/vendedlogs/shortlinks-<slug>/app-access` in `us-east-1`, kept 30 days.
- Order matters. Subscribe to the plan before deploying a non-`free` value.
- To go back to Free, deploy `free` first, then change the plan.
- The stack uses only AWS-managed cache, origin request and response headers policies. Free and Pro allow no custom ones, so keep it that way.

See [Costs](02-costs.md) for what each plan costs.

## Check
- `grep appPricingPlan config/deploy.json` → the value matches the plan you chose for `app.example.com`
- CloudFront console, each distribution → its pricing plan is the one from the table

## If it fails
- The plan and `appPricingPlan` differ: the Free plan does not include access logs. Deploy `appPricingPlan: "free"` before moving the app to Free in the console.

---
← [Step 13: Admin sign-in](13-admin-sign-in.md) · [Step 15: Alarm emails](15-alarm-emails.md) →
