# Step 13: Admin sign-in

Sign in as the admin, set your Google account ID, and deploy again.

**Why:** the app treats you as admin only when both `adminEmail` and `adminGoogleSub` match. · **Time:** 15 minutes, plus one deploy

## Needs
- [Step 12: First deploy](12-first-deploy.md)

## Do
1. Open `https://app.<domain>/` and choose **Sign in with Google**. Use the `adminEmail` account.
2. If `adminGoogleSub` is not your ID yet, the page shows:

   > Your Google account ID is `<digits>`. Add it to `deploy.json` as `adminGoogleSub` and deploy again.

3. Copy the digits into `config/deploy.json`.

   | Setting | Value |
   | --- | --- |
   | `adminGoogleSub` | the digits from the page |

4. Deploy again.
   ```sh
   pnpm run deploy
   ```
5. Sign out, then sign in again. That sign-in creates your member record; a token refresh does not.

If `adminGoogleSub` already held your ID at step 12, skip steps 2 to 4.

## Check
- The setup message is gone, and the menu shows **Members**.
- The **Members** page lists you.

## If it fails
- The setup message still shows: `adminGoogleSub` differs from the digits on the page, or the deploy did not finish.
- **Members** does not list you: sign out and in again; a refreshed session does not create the record.
- No setup message and no admin menu: you signed in with an account other than `adminEmail`, or Google has not verified that email.

---
← [Step 12: First deploy](12-first-deploy.md) · [Step 14: CloudFront plans](14-cloudfront-plans.md) →
