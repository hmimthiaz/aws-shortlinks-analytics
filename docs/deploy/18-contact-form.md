# Step 18: Contact form

Turn on the public contact form with reCAPTCHA Enterprise, in two deploys.

**Why:** until you add `recaptcha`, `/contact` shows only your contact email. · **Time:** 20 minutes, plus two deploys

## Needs
- [Step 6: Google Cloud](06-google-cloud.md)
- [Step 12: First deploy](12-first-deploy.md)

## Do
1. If you skipped it in [Step 6](06-google-cloud.md), create a reCAPTCHA Enterprise **score-based** key for `<domain>` in your Google Cloud project.
2. Likewise, create an API key restricted to the reCAPTCHA Enterprise API.
3. Store the API key. Write it to a file with an editor, never on the command line.

   ```sh
   umask 077
   # edit <file> so it contains {"apiKey":"…"}
   aws secretsmanager create-secret --profile <profile> --region <region> --name shortlinks-<slug>/recaptcha --secret-string file://<file>
   rm <file>
   ```

4. Add this block to `config/deploy.json`, with your own project ID and site key:

   ```json
   "recaptcha": {
     "projectId": "<project-id>",
     "siteKey": "<site-key>",
     "minScore": 0.5,
     "publishForm": false,
     "wafRule": true
   }
   ```

   | Setting | Meaning |
   | --- | --- |
   | `minScore` | Lowest reCAPTCHA score accepted, from 0.1 to 0.9 |
   | `publishForm` | `false` keeps `/contact` showing the email |
   | `wafRule` | `false` skips the `contact-rate-limit-per-ip` rule, for a plan with no rule left |

5. Deploy. The site pages and `/api/contact` live in different stacks, so one deploy would publish the form before its API exists.

   ```sh
   pnpm run deploy
   ```

6. Check the API. Send a made-up token from the site origin:

   ```sh
   body='{"submissionId":"00000000-0000-4000-8000-000000000000","token":"test","topic":"question","name":"Test","email":"test@example.com","message":"Checking the contact API."}'
   curl -s -w ' %{http_code}\n' -X POST https://app.<domain>/api/contact \
     -H 'origin: https://<domain>' -H 'content-type: application/json' \
     -H "x-amz-content-sha256: $(printf %s "$body" | shasum -a 256 | cut -d' ' -f1)" \
     --data "$body"
   ```

7. Remove `publishForm` from the block (or set it to `true`). Deploy again:

   ```sh
   pnpm run deploy
   ```

8. Open `https://<domain>/contact` in a browser and send one message.

## Check
- The curl in step 6 → `{"error":"not_sent"} 400`
- The message from step 8 → appears on the app's Messages page

## If it fails
- The curl answers `503` with `paused`: the secret or key is wrong, Google did not answer, or a daily cap was reached.
- Daily caps are `limits.contactMessagesPerDay` and `limits.contactAssessmentsPerDay`. The WAF rule uses `limits.contactRateLimitPer5Min`. See [Configuration](../configuration.md).
- Each message also passes a hidden honeypot field. A filled one is dropped without a notice.

---
← [Step 17](17-reserved-concurrency.md) · [Step 19](19-go-live.md) →
