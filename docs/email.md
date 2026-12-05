# Email

What the app sends through Amazon SES, the two switches that control it, how bounces are handled and how to preview the emails.

## Sender and setup

- Mail goes out from `no-reply@<mailSubdomain>.<domain>`. `mailSubdomain` defaults to `mail`.
- Every email shows the domain as the sender name.
- The deploy creates the SES identity `<mailSubdomain>.<domain>` with three DKIM CNAME records in your hosted zone.
- It sets no custom MAIL FROM domain and adds no MX or SPF record.
- It also creates the configuration set `shortlinks-<slug>-mail`, which suppresses addresses that bounce or complain.
- Setup steps (production access, verification, Postmaster Tools) are in [Step 16: Email](deploy/16-email.md).

## What is sent

| Email | Sent to | When |
| --- | --- | --- |
| Invite | The invited person | A member or the admin sends an invite |
| You're in | A person who asked to join | The admin approves their request |
| Contact message | `contactEmail`, with the sender as Reply-To | Someone submits the contact form |
| Request digest | `alertEmail` | Daily at `requestDigestHourLocal`, or every `requestDigestEveryHours` hours from it; only when requests are waiting |
| Admin alerts | `alertEmail` | A bounced invite, link checks or the re-check paused, a member at their daily check limit, a link disabled by the re-check |

- Invites are capped site-wide by `limits.inviteEmailsPerDay`. A value of 0 sends none.
- The digest states a count only, never the text of a request.
- At a daily contact cap the form is paused and the API answers 503 with the address in `contactEmail`.
- Admin alerts are plain text with the subject prefixed by `[<domain>]`.
- Each admin alert ends with "Sent by <domain> to the admin alert address."
- See [Configuration](configuration.md) for the settings above.

## Look of the emails

- Invite and welcome emails are HTML with a plain-text version. Notices and admin alerts are plain text.
- The site icon travels inside the message (`multipart/related`, inline), so there are no remote images.
- Links are not rewritten and no tracking pixels are added.
- The app sends the HTML emails as raw messages, so its role also holds `ses:SendRawEmail` on the mail identity and configuration set.

## Switches

Both are top-level settings in `config/deploy.json` and default to `false`.

| Setting | When `false` |
| --- | --- |
| `emailsEnabled` | The app sends no email. The Lambda log shows `Notify skipped (emails off)` for alerts. |
| `invitesEnabled` | Nobody can send invites. Invite requests are closed. |

- Sending an invite needs both switches on.
- CloudWatch alarm emails go through SNS and are sent whatever `emailsEnabled` says.
- AWS Budgets emails are also independent of `emailsEnabled`.

## Bounces and complaints

- The configuration set publishes bounces, complaints and rejects to EventBridge.
- The rule `shortlinks-<slug>-mail-events` passes every bounce to the jobs Lambda, which acts only on permanent invite bounces.
- A permanent bounce of a member's invite sets `invitesOff: bounce` on that member and emails `alertEmail`.
- A permanent bounce of an admin invite emails `alertEmail` only. No record changes.
- Complaints and rejects reach no handler. SES suppresses complaining addresses, and the complaint alarm watches the rate.
- A second bounce for a member already switched off changes nothing.
- Other bounce types, and bounces of other email kinds, are ignored.
- Two alarms watch your sending reputation. See [Operations](operations.md#alarms).

## Preview the emails

```sh
pnpm mail:test you@example.com
```

- It sends the invite and the "You're in" email with sample names. The invite link accepts nothing.
- Without an address it uses `success@simulator.amazonses.com`, which delivers nowhere.
- It uses your deploy profile and stops when `emailsEnabled` is `false`.
- Check the result in Gmail, Apple Mail and Outlook on the web.
