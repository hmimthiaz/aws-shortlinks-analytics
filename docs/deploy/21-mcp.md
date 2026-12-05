# Step 21: MCP connector

Turn on the MCP connector in a safe order: provision it unpublished, subscribe the plan, write the edge key, verify end to end, then publish.

**Why:** publication comes last, so nothing public points at a connector that refuses everyone · **Time:** 45 minutes, plus the deploys

## Needs
- [Step 19: Go live](19-go-live.md)
- [Step 14: CloudFront plans](14-cloudfront-plans.md)
- [Step 17: Reserved concurrency](17-reserved-concurrency.md)
- AWS CLI v2 for the key write in step 6 (it signs with SigV4A).

The connector speaks MCP version 2026-07-28 and the older handshakes for 2025-11-25, 2025-06-18 and 2025-03-26. Nothing for you to set. See [MCP connector](../mcp.md) for what members get.

## Do
1. Check that no live or restorable `mcp` short link exists. A purged one is fine. The deploy preflight refuses otherwise and says how to clear it: delete the link in the app, then wait for the daily purge after `limits.deletedLinkRecoveryDays`.
2. Check Lambda headroom. The result must be at least the app, fetcher and redirect reserved concurrency, plus `mcpReservedConcurrency` (default 10), plus 100. If it is lower, request more first ([Step 17](17-reserved-concurrency.md)).
   ```sh
   aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions --region <region> --profile <awsProfile>
   ```
3. Create both secrets with random values. Run the command twice, once for `mcp-origin` and once for `mcp-token`.
   ```sh
   aws secretsmanager create-secret --name shortlinks-<slug>/mcp-origin --secret-string "$(openssl rand -hex 32)" --region <region> --profile <awsProfile>
   aws secretsmanager create-secret --name shortlinks-<slug>/mcp-token --secret-string "$(openssl rand -hex 32)" --region <region> --profile <awsProfile>
   ```
4. In `config/deploy.json`, set the values below, then deploy.

   | Setting | Value |
   | --- | --- |
   | `mcpEnabled` | `true` |
   | `mcpPublished` | `false` |
   | `mcpPricingPlan` | the plan you will subscribe in step 5: `"pro"` (recommended) or `"free"` |

   `"free"` has no KeyValueStore, so its edge check verifies only the access token's header, shape, audience and expiry. On Pro the edge also checks its signature: access tokens are HS256 JWTs signed with the `mcp-token` key. Pro adds $15 a month, so consider raising `limits.monthlyBudgetUsd`.
   ```sh
   pnpm run deploy
   ```
5. Straight after that deploy, open CloudFront in the console and subscribe `mcp.example.com` to the same plan. Never leave it on pay-as-you-go: it has no bill ceiling.

   To move a distribution that is already on Free to Pro, change its plan to Pro in the console first, because Free has no KeyValueStore. Then set `mcpPricingPlan` to `"pro"` and deploy, then write the edge key (step 6) at once: until then every `/mcp` request gets 401.
6. Pro only: write the edge key. Until you do, every `/mcp` request gets 401 at the edge.

   First read the key store ARN, then its ETag from the data plane (the control-plane ETag is a different value, and `put-key --if-match` wants this one).
   ```sh
   aws cloudfront describe-key-value-store --name shortlinks-<slug>-mcp-keys --query KeyValueStore.ARN --output text --profile <awsProfile>
   aws cloudfront-keyvaluestore describe-key-value-store --kvs-arn <arn> --query ETag --output text --profile <awsProfile>
   ```
   Then write the `mcp-token` secret as the key `token-key`.
   ```sh
   aws cloudfront-keyvaluestore put-key --kvs-arn <arn> --if-match <etag> --key token-key --value "$(aws secretsmanager get-secret-value --secret-id shortlinks-<slug>/mcp-token --query SecretString --output text --region <region> --profile <awsProfile>)" --profile <awsProfile>
   ```
   This puts the secret on the `aws` command line, which other local users can see in `ps` for the second it runs. On a shared machine, read it from a file instead.
   ```sh
   umask 077; f=$(mktemp); printf '%s' "$(aws secretsmanager get-secret-value --secret-id shortlinks-<slug>/mcp-token --query SecretString --output text --region <region> --profile <awsProfile>)" > "$f"
   aws cloudfront-keyvaluestore put-key --kvs-arn <arn> --if-match <etag> --key token-key --value "file://$f" --profile <awsProfile>
   rm -f "$f"
   ```
   `printf` is a shell builtin, so the value never appears in `ps`. The value must stay under 1 KB.
7. Verify, still unpublished.
   ```sh
   curl -s https://mcp.example.com/.well-known/oauth-protected-resource
   curl -si -X POST https://mcp.example.com/mcp
   payload=$(printf '{"aud":"https://mcp.example.com/mcp","exp":4102444800}' | base64 | tr '+/' '-_' | tr -d '=\n')
   curl -si -X POST -H "authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6ImF0K2p3dCJ9.$payload.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" https://mcp.example.com/mcp
   ```
   - The first shows `"resource":"https://mcp.example.com/mcp"`.
   - The second answers 401 with a `www-authenticate` header.
   - The third sends a forged token: the right header, `aud` and a future `exp`, but a wrong signature. Pro: 401 with `x-cache: FunctionGeneratedResponse`. Free: 401 from the Lambda without `www-authenticate`.

   On every plan the edge's 401s carry `www-authenticate`. The Lambda's own 401 does not, because the Function URL renames it; apps find the sign-in through the well-known metadata.

   Prove the edge function answered the second 401 (on Pro also the third), not the Lambda. Its `x-cache` header contains `FunctionGeneratedResponse`. AWS documents no exact value, so match the word, not the whole line:
   ```sh
   curl -si -X POST https://mcp.example.com/mcp | grep -i '^x-cache:.*FunctionGeneratedResponse'
   ```
   It prints one line. Then connect one AI app to `https://mcp.example.com/mcp`, sign in, approve on `https://app.example.com/connect`, and call `list_links`. Apps that redirect to a custom scheme (such as `cursor://`) are not accepted.

   Approval is one DynamoDB transaction across both tables, under the app role's `dynamodb:LeadingKeys` condition on the MCP table. The MCP Lambda's data-table access is limited the same way to the partitions it uses. If approval or a tool call fails with an access error, stop and report it. Do not widen IAM by hand.
8. Publish. In `config/deploy.json` set `mcpPublished` to `true`. On Pro, also set `mcpDistributionId` to the Mcp stack output `McpDistributionId`, which turns on the connector's access logs. Then deploy.
   ```sh
   pnpm run deploy
   ```

## Check
- `https://example.com/mcp` shows the MCP page.
- `https://example.com/.well-known/api-catalog` answers.
- Account in the app shows Connected apps.

## If it fails
- The Free subscription shows a "features not included" error: check the web ACL's rate rule. Otherwise go back to step 5 and subscribe `mcp.example.com` to Pro instead, set `mcpPricingPlan: "pro"` and deploy, then do step 6. Never go straight to step 6: the key store exists only after the `"pro"` deploy.
- The deploy stops with a missing-secret message: create it (step 3).
- Every `/mcp` call is 401 on Pro right after step 5: the `token-key` is not written (step 6).
- Something is wrong after publishing: set `mcpPublished: false` and deploy. The public page and discovery files disappear while the stacks stay; the Connected apps screens stay, so members can still disconnect apps.

## Change plan later
Safe order, so the connector never refuses everyone for longer than it must.

- Free to Pro: upgrade the plan in the CloudFront console first (upgrades apply at once). Then set `mcpPricingPlan: "pro"` and deploy. Then step 6 right away, because until the key is written `/mcp` refuses everyone. Then step 7.
- Pro to Free: set `mcpPricingPlan: "free"` and deploy first, which drops the KeyValueStore that Free does not include. Then downgrade in the console (downgrades apply at the next billing cycle).

---
← [Step 20](20-invites-on.md) · [Remove everything](remove.md) →
