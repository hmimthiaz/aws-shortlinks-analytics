# Step 15: Alarm emails

Confirm the two Amazon SNS subscriptions so alarm emails reach you.

**Why:** an alarm only emails you once its subscription is confirmed · **Time:** 5 minutes

## Needs
- [Step 12: First deploy](12-first-deploy.md)

## Do
1. Open the inbox for `alertEmail`, or `adminEmail` if you did not set `alertEmail`.
2. Find two emails from AWS Notifications asking you to confirm a subscription.
3. Click **Confirm subscription** in each.

| Topic | Region | Carries |
| --- | --- | --- |
| `shortlinks-<slug>-edge-alerts` | `us-east-1` | Blocked-request alarm for the redirect web ACL |
| `shortlinks-<slug>-alerts` | `<region>` | Redirect throttles, failed or stalled stats runs, failed re-check runs, mail bounces and complaints |

- The first deploy can raise one more email: the stats-stalled alarm stays in alarm until the first successful stats run.
- Alarm emails are sent whether or not `emailsEnabled` is `true`.
- Changing `alertEmail` later needs a deploy and a new confirmation.

## Check
- ```sh
  aws sns list-subscriptions-by-topic --profile <profile> --region <region> \
    --topic-arn arn:aws:sns:<region>:<account>:shortlinks-<slug>-alerts
  ```
  → `SubscriptionArn` is an ARN, not `PendingConfirmation`
- The same command with `us-east-1` in both places and `shortlinks-<slug>-edge-alerts` as the topic → same result

## If it fails
- No email arrives: check the spam folder, then check that the address is the one in `alertEmail` or `adminEmail`.
- A subscription shows `PendingConfirmation`: the link in the email was not opened.

See [Operations](../operations.md) for the full alarm list and how to investigate abuse.

---
← [Step 14: CloudFront plans](14-cloudfront-plans.md) · [Step 16: Email](16-email.md) →
