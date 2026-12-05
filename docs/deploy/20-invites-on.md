# Step 20: Turn invites on

Open the app to invited members and to join requests.

**Why:** Until now only the admin can use the app · **Time:** 15 minutes

## Needs
- [Step 16: Email](16-email.md)
- [Step 19: Go live](19-go-live.md)

## Do
1. In `config/deploy.json`, set both values.

   | Setting | Value |
   | --- | --- |
   | `emailsEnabled` | `true` |
   | `invitesEnabled` | `true` |

   `invitesEnabled` needs `emailsEnabled`. With either off, invites are refused.
2. Deploy again.
   ```sh
   pnpm run deploy
   ```
3. In the app, open **Invites** and send an invite to a second Google account you own.
4. Open the invite email, then sign in with that account and accept it.
5. Sign in with a third Google account that has no invite, and send the **Ask to join** form.

## Check
- Second account → the invite email arrives and accepting it makes the account a member.
- Third account → the app shows the request form, because join requests open with `invitesEnabled`.
- The admin sees the new request on the **Requests** page. See [members](../members.md).

## If it fails
- No request form → `invitesEnabled` is still `false` in the deployed settings. Deploy again.
- No invite email → check [Step 16](16-email.md) and `emailsEnabled`.

---
← [Step 19](19-go-live.md) · [Step 21: MCP connector](21-mcp.md) →
