# Prerequisites

What you need before you deploy, and where to get each item.

## Required

| Item | Why | Where to get it | Set up in |
| --- | --- | --- | --- |
| AWS account not on the Free Tier plan | CloudFront flat-rate plans are not open to accounts on the Free Tier plan. | [AWS sign-up](https://aws.amazon.com/) | [Costs](02-costs.md), [AWS sign-in](03-aws-sso.md) |
| Route 53 public hosted zone for your domain, in that account | The deploy creates DNS records in it. Leave the apex without A or AAAA records. | Route 53 console | [Domain](04-domain.md) |
| Node.js 24 or later | `package.json` requires `>=24`. | [nodejs.org](https://nodejs.org/) | [Install](09-install.md) |
| pnpm | The scripts run through pnpm. `packageManager` in `package.json` pins the version. | [pnpm.io](https://pnpm.io/) | [Install](09-install.md) |
| AWS CLI v2 | Sign-in, secrets and checks. | [AWS CLI install guide](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) | [AWS sign-in](03-aws-sso.md) |
| git | Clone the project. | [git-scm.com](https://git-scm.com/) | [Install](09-install.md) |
| Google Cloud project | Members sign in with Google. | [Google Cloud console](https://console.cloud.google.com/) | [Google Cloud](06-google-cloud.md) |

## Required to create links

| Item | Why | Where to get it | Set up in |
| --- | --- | --- | --- |
| Google Web Risk API key | Every link created or edited is checked. | Google Cloud console | [Secrets](10-secrets.md) |

- The stacks deploy without the key.
- Add the key before anyone creates links.

## Optional

| Item | Why | Where to get it | Set up in |
| --- | --- | --- | --- |
| SES production access | Send email to members and visitors. | AWS SES console | [Email](16-email.md) |
| reCAPTCHA Enterprise | Protect the contact form. | Google Cloud console | [Contact form](18-contact-form.md) |
| Google Analytics 4 ID | Measure the public site. Set as `googleAnalyticsId`. | Google Analytics | [deploy.json](07-deploy-json.md) |
