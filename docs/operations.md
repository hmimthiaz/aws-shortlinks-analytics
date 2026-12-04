# Operations

Alarms, investigating abuse, recounting click stats, rotating secrets, the jobs Lambda permissions and Lambda concurrency.

## Alarms

Seven alarms email `alertEmail` (default `adminEmail`) through SNS. Confirm both AWS subscription emails after the first deploy. See [Step 15](deploy/15-alarm-emails.md).

| Alarm | Fires when | Topic |
| --- | --- | --- |
| `shortlinks-<slug>-waf-blocked` | The redirect web ACL blocks 1000 or more requests in 5 minutes | `shortlinks-<slug>-edge-alerts` (`us-east-1`) |
| `shortlinks-<slug>-throttles` | The redirect Lambda is throttled 10 or more times in 5 minutes | `shortlinks-<slug>-alerts` |
| `shortlinks-<slug>-stats-failed` | A stats run fails | `shortlinks-<slug>-alerts` |
| `shortlinks-<slug>-stats-stalled` | No stats run succeeded in a day | `shortlinks-<slug>-alerts` |
| `shortlinks-<slug>-recheck-failed` | The nightly re-check Lambda reports an error | `shortlinks-<slug>-alerts` |
| `shortlinks-<slug>-mail-bounces` | The SES bounce rate is 4% or more | `shortlinks-<slug>-alerts` |
| `shortlinks-<slug>-mail-complaints` | The SES complaint rate is 0.08% or more | `shortlinks-<slug>-alerts` |

- The stalled alarm is in alarm after the first deploy until the first stats run succeeds. It can send one email.
- Missing data counts as a breach only for the stalled alarm. For the others it counts as healthy.

## Investigating abuse

- Normal operation stores no visitor IP address. WAF logging is off unless you turn it on. See [Privacy](privacy.md).
- To see who is behind an attack, turn on logging for the web ACL `shortlinks-<slug>-redirect-acl` in the WAF console.
- WAF logs record client IP addresses while logging is on.
- Investigate, then turn logging off and delete the logs.
- Never rename or replace the web ACLs `shortlinks-<slug>-redirect-acl` and `shortlinks-<slug>-admin-acl`.
- A CloudFront flat-rate plan does not let its web ACL be removed while the plan is active.

## Recount click stats

- Every run recounts its days from the raw logs and overwrites their totals.
- A failed short run is fixed by the next run. A failed full run needs a manual recount of the days it covered.
- See [Click analytics](click-analytics.md) for how clicks are counted.

Recount one day by starting the stats state machine with that date. The date cannot be in the future.

```sh
aws stepfunctions start-execution --profile <profile> --region <region> \
  --state-machine-arn arn:aws:states:<region>:<account>:stateMachine:shortlinks-<slug>-stats \
  --input '{"mode":"full","date":"2026-12-01"}'
```

- Check first that no other run is in progress: `aws stepfunctions list-executions --profile <profile> --region <region> --status-filter RUNNING --state-machine-arn <arn>`.
- The workgroup stops a stats query that scans more than 1 GiB, and that run fails.
- Repeat the command for each day you need.

## Rotate secrets

| Secret | Rotate? | How |
| --- | --- | --- |
| `shortlinks-<slug>/web-risk` | Yes | `put-secret-value` with the new key. Functions pick it up on their next cold start. |
| `shortlinks-<slug>/google-oauth` | Yes | Update the secret, then copy it into Cognito. |
| `shortlinks-<slug>/recaptcha` | Yes | `put-secret-value` with `{"apiKey":"..."}`, as for Web Risk. The app picks it up on its next cold start. |
| `shortlinks-<slug>/address-key` | No | Stored hashes of invited and rejected addresses depend on it. |

### Web Risk key

Write the new key to a file only you can read, then store it and remove the file.

```sh
umask 077
# edit <file> so it contains {"apiKey":"..."}
aws secretsmanager put-secret-value --profile <profile> --region <region> \
  --secret-id shortlinks-<slug>/web-risk --secret-string file://<file>
rm <file>
```

### Google client secret

- Update `shortlinks-<slug>/google-oauth` the same way, with `{"clientId":"...","clientSecret":"..."}`.
- CloudFormation does not re-read an unchanged secret reference, so copy the new secret into Cognito as well.
- `update-identity-provider` replaces the whole provider-details map, and the saved map holds the client secret. Keep it in a private temporary folder.

```sh
umask 077; d=$(mktemp -d)
aws cognito-idp describe-identity-provider --profile <profile> --region <region> \
  --user-pool-id <pool id> --provider-name Google \
  --query IdentityProvider.ProviderDetails > "$d/provider.json"
# edit only client_secret in "$d/provider.json"
aws cognito-idp update-identity-provider --profile <profile> --region <region> \
  --user-pool-id <pool id> --provider-name Google \
  --provider-details "file://$d/provider.json"
rm -rf "$d"
```

## Jobs Lambda permissions

The jobs Lambda `shortlinks-<slug>-jobs` runs the cleanup, the digest, bounce handling and blocklist sweeps. Its role holds these permissions.

| Resource | Actions |
| --- | --- |
| Data table | `GetItem`, `Query`, `Scan`, `UpdateItem`, `PutItem`, `DeleteItem`, `ConditionCheckItem`, `BatchWriteItem` |
| Data table index `gsi1` | `Query` |
| Stats table | `Query`, `BatchWriteItem` |
| User pool | `cognito-idp:ListUsers`, `cognito-idp:AdminDeleteUser` |
| Mail identity and configuration set `shortlinks-<slug>-mail` | `ses:SendEmail` |
| Secret `shortlinks-<slug>/address-key` | `secretsmanager:GetSecretValue`, `secretsmanager:DescribeSecret` |
| Its own log group | `logs:CreateLogStream`, `logs:PutLogEvents` |

- The daily schedules are `shortlinks-<slug>-cleanup` (at `cleanupHourLocal`) and `shortlinks-<slug>-digest` (at `requestDigestHourLocal`), in `timeZone`.
- The rule `shortlinks-<slug>-mail-events` sends every SES bounce to the Lambda. It acts only on permanent invite bounces. See [Email](email.md#bounces-and-complaints).

## Lambda concurrency

- New AWS accounts often start with a Lambda concurrency limit of 10. Raise it in Service Quotas (quota `L-B99A9384`) before reserving any.
- Link checks hold the app and fetcher functions for seconds, so reserve capacity only after the raise.
- The three settings are `redirectReservedConcurrency`, `appReservedConcurrency` and `fetcherReservedConcurrency`, each `null` or at least 1.
- The values you set must add up to 900 or less. The config is rejected otherwise.
- Steps are in [Step 17: Reserved concurrency](deploy/17-reserved-concurrency.md). Values are listed in [Configuration](configuration.md).
