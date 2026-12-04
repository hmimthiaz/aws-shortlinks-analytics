# Step 10: Secrets

Store the Google sign-in client and the link-check key in AWS Secrets Manager.

**Why:** the first deploy reads the Google client from Secrets Manager. · **Time:** 10 minutes

## Needs
- [Step 3: AWS SSO](03-aws-sso.md)
- [Step 6: Google Cloud](06-google-cloud.md)
- [Step 7: deploy.json](07-deploy-json.md), for `region` and the `<slug>`

## Do
Store every secret in the `region` from `config/deploy.json`. Write each value to a file with an editor; never put it on the command line.

| Secret | JSON | When |
| --- | --- | --- |
| `shortlinks-<slug>/google-oauth` | `{"clientId":"…","clientSecret":"…"}` | Required. The deploy fails at the Google provider without it. |
| `shortlinks-<slug>/web-risk` | `{"apiKey":"…"}` | Link checks. The deploy does not need it; checks answer `503` without it. |
| `shortlinks-<slug>/recaptcha` | `{"apiKey":"…"}` | Only with the contact form; [Step 18](18-contact-form.md) stores it. |
| `shortlinks-<slug>/address-key` | made by the deploy | Never create, delete, or rotate it. |

1. Store the Google sign-in client from step 6.
   ```sh
   umask 077
   # edit google-oauth.json so it contains {"clientId":"…","clientSecret":"…"}
   aws secretsmanager create-secret --profile <profile> --region <region> \
     --name shortlinks-<slug>/google-oauth --secret-string file://google-oauth.json
   rm google-oauth.json
   ```
2. Store the Web Risk key from step 6.
   ```sh
   umask 077
   # edit web-risk.json so it contains {"apiKey":"…"}
   aws secretsmanager create-secret --profile <profile> --region <region> \
     --name shortlinks-<slug>/web-risk --secret-string file://web-risk.json
   rm web-risk.json
   ```
   `umask 077` makes each new file readable only by you.

## Check
- `aws secretsmanager list-secrets --profile <profile> --region <region> --query "SecretList[].Name"` → lists `shortlinks-<slug>/google-oauth` and `shortlinks-<slug>/web-risk`.

## If it fails
- `ResourceExistsException`: the secret is already there. Write the file again, then replace the value:
  ```sh
  aws secretsmanager put-secret-value --profile <profile> --region <region> \
    --secret-id shortlinks-<slug>/google-oauth --secret-string file://google-oauth.json
  ```
- Link checks answer `503` with `check_unavailable` after deploy: the `web-risk` secret is missing, in another region, or not `{"apiKey":"…"}`.

---
← [Step 9: Install](09-install.md) · [Step 11: Bootstrap](11-bootstrap.md) →
