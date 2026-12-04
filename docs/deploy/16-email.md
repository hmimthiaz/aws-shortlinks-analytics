# Step 16: Email

Check that Amazon SES can send from your mail subdomain, then turn email on.

**Why:** invites, "You're in" emails and the daily digest only send once `emailsEnabled` is `true` · **Time:** 10 minutes, plus waiting for DNS (minutes, up to 72 hours)

## Needs
- [Step 12: First deploy](12-first-deploy.md)
- [Step 5: Slow requests](05-slow-requests.md), with SES production access approved

## Do
1. Wait until the mail identity is verified.

   ```sh
   aws sesv2 get-email-identity --profile <profile> --region <region> --email-identity <mailSubdomain>.<domain>
   ```

   `mailSubdomain` defaults to `mail`.
2. Open [Google Postmaster Tools](https://postmaster.google.com) and add `<mailSubdomain>.<domain>`.
3. Add the TXT record Google shows to the hosted zone by hand, in the Route 53 console, then verify.
4. Set `"emailsEnabled": true` in `config/deploy.json`, then deploy again.

   ```sh
   pnpm run deploy
   ```
5. Send yourself the two emails people receive.

   ```sh
   pnpm mail:test you@example.com
   ```

- Without an address, `pnpm mail:test` sends to the SES simulator, which delivers nowhere.
- It sends an invite and a "You're in" email with sample names and an invite link that accepts nothing.
- Look at them in Gmail, Apple Mail and Outlook on the web.

## Check
- Step 1 → `"VerifiedForSendingStatus": true` and, under `DkimAttributes`, `"Status": "SUCCESS"`
- `pnpm mail:test you@example.com` → both emails arrive

## If it fails
- `pnpm mail:test` stops with `emailsEnabled is false in the deploy config`: set it to `true` and deploy again.
- SES refuses the address as not verified: the account is still in the SES sandbox. Finish [Step 5](05-slow-requests.md).
- Verification stays pending: DNS changes can take up to 72 hours to spread. Keep checking the identity.

See [Email](../email.md) for what the app sends and the bounce handling.

---
← [Step 15: Alarm emails](15-alarm-emails.md) · [Step 17: Reserved concurrency](17-reserved-concurrency.md) →
