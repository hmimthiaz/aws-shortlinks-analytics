# Operations

Alarms, investigating abuse, recounting click stats, rotating secrets, the MCP connector, the jobs Lambda permissions, Lambda concurrency and upgrading to 1.2.0.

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

With `mcpEnabled`, an eighth alarm watches the MCP Lambda.

| Alarm | Fires when | Topic |
| --- | --- | --- |
| `shortlinks-<slug>-mcp-invocations` | The MCP Lambda runs `mcpInvocationsAlarmPer5Min` or more times in 5 minutes | `shortlinks-<slug>-alerts` |

- Each MCP daily cap emails `alertEmail` once a day when it is reached: tool calls, sign-ins, client registrations and token requests (`limits.mcpCallsPerDay`, `mcpAuthorizeRequestsPerDay`, `mcpRegistrationsPerDay`, `mcpTokenRequestsPerDay`), only when `emailsEnabled` is true.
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

### MCP token key

Only with `mcpEnabled`. Rotate at a quiet time.

1. Store a new value.
   ```sh
   aws secretsmanager put-secret-value --secret-id shortlinks-<slug>/mcp-token --secret-string "$(openssl rand -hex 32)" --region <region> --profile <awsProfile>
   ```
2. On `mcpPricingPlan: "pro"`, write the same value to the KeyValueStore as in [Step 21](deploy/21-mcp.md): read the key store ARN and its data-plane ETag, then `put-key` with `--key token-key`.
3. Force new Lambda instances so they read the new value.
   ```sh
   aws lambda update-function-configuration --function-name shortlinks-<slug>-mcp --description "key rotated <date>" --region <region> --profile <awsProfile>
   ```

- Access tokens (HS256 JWTs signed with this key, checked at the edge on Pro) already issued stop working. Apps refresh and carry on.
- Each member's pseudonym in the token's `sub` changes with the key; nothing stores it, so nothing else needs updating.
- One known edge, accepted: a refresh retried within 10 seconds across the rotation gets a refresh token the server does not know, so that app's next refresh is refused and the member reconnects it.

### MCP origin secret

Only with `mcpEnabled`. CloudFront sends this secret to the MCP Lambda as a header.

1. Store a new value and note the `VersionId` it prints.
   ```sh
   aws secretsmanager put-secret-value --secret-id shortlinks-<slug>/mcp-origin --secret-string "$(openssl rand -hex 32)" --region <region> --profile <awsProfile>
   ```
2. Wait 5 minutes. Every MCP Lambda instance then accepts the old and the new value.
3. Set `mcpOriginSecretVersionId` to that `VersionId` and run `pnpm run deploy`. CloudFormation re-reads a secret only when the template text changes, so the pin is what moves CloudFront to the new value.

The old value stays accepted as the previous version until the next rotation.

## MCP connector

Settings are in [Configuration](configuration.md); first set-up is [Step 21](deploy/21-mcp.md).

The MCP Lambda's Function URL is public (auth `NONE`), because CloudFront origin access control needs a body-hash header that MCP apps do not send; the Lambda answers 403 to any request without the origin secret CloudFront adds. Direct hits skip WAF and cost one invocation each, limited by `mcpReservedConcurrency` and reported by the invocations alarm.

- Pause: set `mcpPaused: true` and deploy. The Lambda's reserved concurrency becomes 0 and the `/mcp` page says the connector is paused.
- Unpublish: set `mcpPublished: false` and deploy. The public page and discovery files go; the stacks and the Connected apps screens stay.
- Turn off:
  1. Set `mcpPaused: true` and `mcpPublished: false`, then run `pnpm run deploy`. Reserved concurrency 0 stops the Lambda at once, and members can still disconnect apps in the app.
  2. If the MCP distribution is on a plan, cancel it and wait until the cancellation has taken effect. On Pro that is the end of the current billing cycle; on Free it is at once. A distribution on a plan cannot be deleted. See "Deleting a distribution with a pricing plan" in [AWS flat-rate pricing plans](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html).
  3. Set `mcpEnabled: false` and run `pnpm run deploy`.
  4. Delete the stacks promptly, because the distribution runs pay-as-you-go from the cancellation. `cdk deploy` never deletes stacks that have left the app. Delete `Mcp`, wait for it to finish, then `McpEdge`.
     ```sh
     aws cloudformation delete-stack --stack-name shortlinks-<slug>-mcp --region <region> --profile <awsProfile>
     aws cloudformation delete-stack --stack-name shortlinks-<slug>-mcp-edge --region us-east-1 --profile <awsProfile>
     ```
- The two secrets (`shortlinks-<slug>/mcp-origin`, `shortlinks-<slug>/mcp-token`) stay until you delete them.
- While `mcpEnabled` is false, the daily cleanup deletes every app connection, so turning MCP back on never revives one. Wait for one cleanup run (at `cleanupHourLocal`) before turning it back on.

### Change plan

Always in this order.

- Free to Pro: upgrade the distribution in the CloudFront console first. Then set `mcpPricingPlan: "pro"` and run `pnpm run deploy`. Write the edge key at once, as in step 6 of [Step 21](deploy/21-mcp.md); `/mcp` refuses everyone until then. Then verify, as in step 7.
- Pro to Free: set `mcpPricingPlan: "free"` and deploy first, which drops the KeyValueStore. Then downgrade in the console; it takes effect at the next billing cycle.
- Never the reverse order.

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
- With MCP on, `mcpReservedConcurrency` (default 10) counts too.
- The values you set must add up to 900 or less. The config is rejected otherwise.
- Steps are in [Step 17: Reserved concurrency](deploy/17-reserved-concurrency.md). Values are listed in [Configuration](configuration.md).

## Upgrading to 1.2.0

With MCP off, three changes still apply.

- robots.txt carries `Content-Signal: search=yes, ai-input=yes, ai-train=no`. Set `allowAiTraining` to change it.
- `mcp` is a reserved code. An existing `mcp` link keeps working while MCP is off. The preflight refuses to enable MCP while that link is live or still restorable, and accepts it once the link is purged.
- Markdown copies of the pages and the referrer CloudFront Function change.

`subdomains.mcp` defaults to `mcp`. The rule that `subdomains.app`, `subdomains.auth`, `subdomains.mcp` and `mailSubdomain` all differ applies only with MCP on.
