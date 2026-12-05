# Deploy guide

Deploy your own short-link service to AWS, from an empty account to a live site.

## What you get

- A short-link redirector on your own domain, served by CloudFront.
- A members' app where signed-in users create and manage links.
- Link safety checks on every link created or edited.
- Click analytics for each link.
- A public site and contact form, with content from your own config files.

Topic pages describe each part once it is running: [configuration](../configuration.md), [operations](../operations.md), [privacy](../privacy.md).

## The order

Do the parts in order. Each step links to its own page.

### Part A: Accounts and prerequisites

1. [Prerequisites](01-prerequisites.md)
2. [Costs](02-costs.md)
3. [AWS sign-in with SSO](03-aws-sso.md)
4. [Domain](04-domain.md)
5. [Slow requests](05-slow-requests.md)
6. [Google Cloud](06-google-cloud.md)

### Part B: Config files

7. [deploy.json](07-deploy-json.md)
8. [site.json](08-site-json.md)
   - 8b. [Blocked codes](08b-blocked-codes.md)

### Part C: Deploy

9. [Install](09-install.md)
10. [Secrets](10-secrets.md)
11. [Bootstrap](11-bootstrap.md)
12. [First deploy](12-first-deploy.md)
13. [Admin sign-in](13-admin-sign-in.md)
14. [CloudFront plans](14-cloudfront-plans.md)
15. [Alarm emails](15-alarm-emails.md)
16. [Email](16-email.md)
17. [Reserved concurrency](17-reserved-concurrency.md)
18. [Contact form](18-contact-form.md)
19. [Go live](19-go-live.md)
20. [Turn invites on](20-invites-on.md)
21. [MCP connector](21-mcp.md)

### Part D: Remove

- [Remove the deployment](remove.md)

## The deploys

Run `pnpm run deploy` each time. It is safe to re-run.

| Deploy | When | Setting |
| --- | --- | --- |
| 1 | Core stacks. Needs the `google-oauth` secret first. | none |
| 2 | Only if the admin's Google ID is not yet known. | `adminGoogleSub` |
| 3 | Email. | `emailsEnabled` |
| 4 | Reserved concurrency. | `limits.appReservedConcurrency`, `limits.fetcherReservedConcurrency`, `limits.redirectReservedConcurrency` |
| 5 | Contact API on, form hidden. | `recaptcha` with `publishForm: false` |
| 6 | Contact form shown. | `recaptcha.publishForm` removed or `true` |
| 7 | Invites and join requests on. | `invitesEnabled` |
| 8 | MCP connector provisioned, unpublished. | `mcpEnabled`, `mcpPricingPlan` |
| 9 | MCP connector published. | `mcpPublished`, `mcpDistributionId` |

- No deploy is needed for the Web Risk secret.
- A CloudFront plan change needs a deploy only when `appPricingPlan` moves to or from `free`. See [Step 14](14-cloudfront-plans.md).
- Deploys 5 and 6 apply only if you turn on the contact form.
- Once you understand the steps, you can combine deploys, except 5 and 6. Combined, they publish the form before its API exists.

## Time

The steps add up to about five hours. AWS approval of SES and the Lambda quota, and DNS checks, can add days of waiting.
