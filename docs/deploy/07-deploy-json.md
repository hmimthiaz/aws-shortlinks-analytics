# Step 7: Fill in deploy.json

Copy the example deploy config and fill in the values from steps 3 to 6.

**Why:** every deploy reads its account, domain and settings from this file. · **Time:** 15 minutes.

## Needs
- [Step 3: AWS SSO](03-aws-sso.md)
- [Step 4: Domain](04-domain.md)
- [Step 6: Google Cloud](06-google-cloud.md)

> **Decide once, before the first deploy.** These settings name resources, certificates or stored data. Changing them later leaves old resources behind or splits data.
>
> | Setting | Why it is fixed |
> | --- | --- |
> | `stackSlug` | Names every stack and named resource (`shortlinks-<slug>-…`). Set your own, or delete the line to use your domain with dots as dashes. Never keep the example's `example-com` for another domain. |
> | `timeZone` | Days and schedules use it. Changing it splits daily stats. |
> | `subdomains.app`, `subdomains.auth` | Renaming means new certificates. Renaming `auth` also means a new sign-in domain and Google redirect URI. |
> | `mailSubdomain` | Emails come from `no-reply@<mailSubdomain>.<domain>`. |
> | `region` | Where the stacks and their data live. |

## Do
1. Clone the project and work from its folder for every later step.

   ```sh
   git clone <repository-url>
   cd aws-shortlinks-analytics
   ```

2. Copy the example. `config/deploy.json` is git-ignored. To keep the file somewhere else, set `SHORTLINKS_CONFIG` to its path.

   ```sh
   cp config/deploy.example.json config/deploy.json
   ```

3. Set the required fields. None has a default.

   | Field | Example | Where it comes from |
   | --- | --- | --- |
   | `awsProfile` | `"<profile>"` | The CLI profile from [step 3](03-aws-sso.md). Deploys use only this profile. Empty (`""`) uses your default credentials. |
   | `expectedAccountId` | `"<account>"` | The 12-digit account ID from [step 3](03-aws-sso.md). Deploys refuse any other account. |
   | `region` | `"<region>"` | Your choice, such as `eu-west-1`. CloudFront's certificate and WAF always go in `us-east-1`. |
   | `domain` | `"example.com"` | The domain from [step 4](04-domain.md). Lowercase, bare, never `www.`. |
   | `hostedZoneId` | `"Z0123456789EXAMPLE"` | The Route 53 hosted zone ID from [step 4](04-domain.md). |
   | `adminEmail` | `"you@example.com"` | The Google account you sign in with as admin. Alarm and budget emails go here unless `alertEmail` is set. |
   | `contactEmail` | `"you@example.com"` | Your choice. Receives contact form notices. `/contact` shows it while the form is off. |
   | `operatorName` | `"Your Name"` | Your choice. The person or company named on the terms and privacy pages, and on About when `operator` is set. 1-100 characters. |
   | `timeZone` | `"Asia/Dubai"` | Your choice. An IANA name, or `UTC`. Decide once. |
   | `adminGoogleSub` | `"0"` | Digits only. Any digits work for now; [step 13](13-admin-sign-in.md) shows your ID and you set it then. |
   | `limits` | the example's block | Keep the example's `limits` object. Every value in it has a default. |

4. Set `stackSlug`, or delete the line.

   | Choice | Result |
   | --- | --- |
   | `"stackSlug": "<slug>"` | 1-15 lowercase letters, digits and dashes, starting and ending with a letter or digit. |
   | Line deleted | Your domain with dots as dashes, such as `example-com`. |

5. Leave these off for now. Later steps turn them on.

   | Setting | Value now | Turned on in |
   | --- | --- | --- |
   | `emailsEnabled` | `false` | [Step 16: Email](16-email.md) |
   | `invitesEnabled` | `false` | [Step 20: Invites on](20-invites-on.md) |
   | `recaptcha` | `null` | [Step 18: Contact form](18-contact-form.md) |
   | `limits.appReservedConcurrency`, `limits.fetcherReservedConcurrency`, `limits.redirectReservedConcurrency` | `null` | [Step 17: Reserved concurrency](17-reserved-concurrency.md) |
   | `appPricingPlan` | `"free"` | [Step 14: CloudFront plans](14-cloudfront-plans.md) |

6. Optional: set `alertEmail`, and `googleAnalyticsId` if you made one in [step 6](06-google-cloud.md).
   `null` sends alerts to `adminEmail` and leaves analytics off.
7. Every other setting: defaults are fine; see [Configuration](../configuration.md).

## Check
- The file is checked in [step 9](09-install.md), after the install. That check prints `config ok`, or names each bad field.

---
← [Step 6](06-google-cloud.md) · [Step 8](08-site-json.md) →
