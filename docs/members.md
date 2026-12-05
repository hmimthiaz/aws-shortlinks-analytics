# Members

Who can use the app and how they get in: join requests, invites, the rules on members' links, deleting and blocking accounts, the nightly cleanup and the address key.

Settings are named in backticks with their defaults; every limit is listed in [Configuration](configuration.md#limits).

## Who is who

| Person | How they get there |
| --- | --- |
| Admin | The Google account matching `adminEmail` and `adminGoogleSub`; see [App](app.md#sign-in) |
| Member | Joined by an invite, by an approved request, or is the admin |
| Stranger | Signed in with Google, not yet a member |

- The admin gets a member record (`via: admin`) at their first sign-in.
- That record is skipped, with a warning in the log, if the admin's address is already held by another member or an invite.
- The admin cannot block, delete or invite their own account.
- Members are listed under Members by how they joined: `invite`, `request` or `admin`. The admin's own row opens Account; every other row opens that member's page.

## Switches

| Setting | Default | Opens |
| --- | --- | --- |
| `invitesEnabled` | `false` | Join requests; invites also need `emailsEnabled` |
| `emailsEnabled` | `false` | Sending mail, invites included; see [Email](email.md) |

- With `invitesEnabled` off, a stranger sees "Members only, for now." and the request form is closed.
- Turning both on is a deploy step: [Invites on](deploy/20-invites-on.md).

## Screens before the app

| Person | Headline |
| --- | --- |
| Signed out | "Hello there. Good to see you.", or "Welcome aboard." after an invite link |
| Stranger, requests open | "Almost there. Tell us about you.", with the request form |
| Stranger, requests closed | "Members only, for now." |
| Request pending | "Request sent. Sit tight." |
| Request rejected | "Not this time." |
| Blocked | "Your account is blocked.", with a "Contact us" button |
| Deleted, restorable | "Changed your mind? It's not too late.", with "Restore my account" |
| Deleted, not restorable | "This account is closed." |
| Server down | "Be right back." |

- "Contact us" opens the contact form, or a mail to `contactEmail` when the form is off.

## Requests

- A stranger with a verified Google email can ask to join, with a reason of up to `requestReasonMaxChars` (default 500) characters.
- A request stays pending for `pendingRequestDays` (default 14). Then cleanup deletes it with the person's sign-in record.
- The admin approves or rejects each request under Requests. Approval sends a welcome email when mail is on.
- A rejection is kept by Google account and by keyed hash of the address for `rejectionCooldownDays` (default 30).
- Until then the person cannot ask again, and members cannot invite that address. The admin can still invite them.
- A person who is a member, pending, rejected, blocked or deleted cannot send a new request.

## Invites

| Setting | Default | Rule |
| --- | --- | --- |
| `openInvitesPerMember` | 5 | Open invites a member may have at once |
| `inviteExpiryDays` | 3 | Days an invite stays open |
| `inviteMemoryDays` | 90 | Days an address is refused new invites after an invite to it ends unused |
| `inviteEmailsPerDay` | 500 | Invite emails the whole site may send per local day, admin included |

### Sending

- Each invite is for one address, which must be a Google account: Gmail, or a Google Workspace address.
- The invite is mailed to the address as typed, and listed under it while it is waiting.
- Matching uses the normalised address: lower case, and for Gmail, dots and anything after `+` dropped. `googlemail.com` counts as `gmail.com`.
- The admin can switch invites off for one member, or grant extra slots (up to 99 in all).
- A permanently bounced invite email also switches that member's invites off; see [Email](email.md).
- If the invite email fails to send, the invite is withdrawn and the slot freed.

### Accepting

- The link in the email works only for the Google account with that address, and its email must be verified.
- A Workspace address also needs the Google token's `hd` claim to match the address's domain.
- An invite from a member fails if that member is no longer active, or a rejection of the address is still running.
- Accepting deletes any request from that person and makes them an active member.

### Limits on addresses

- Invites cannot be cancelled. An open invite stays open until it is accepted, expires or its sender leaves; then its slot frees.
- One live invite per address. Only the admin can send another invite to an address that already has one.
- An invite that expires unused keeps a keyed hash of the address for `inviteMemoryDays`, refusing new member invites to it.
- An invite closed because its sender was blocked or deleted their account keeps that memory for at least `inviteMemoryDays` from closing.
- The address of an active member, or a deleted one not yet purged, refuses every invite: "This person is already a member." (409 `already_member`).
- A blocked member's address gets "We can't invite this address.", like any other refused address, so a block is never revealed.
- Joining marks the keyed hash of the address with the member. The mark has no expiry and goes when the account is purged.
- The admin is exempt from slots, invite memory and rejections, but not from `inviteEmailsPerDay` or blocks.

## Links

| Setting | Default | Rule |
| --- | --- | --- |
| `linksPerUserPerDay` | 20 | New links a member may create per local day |
| `editCooldownHours` | 24 | Hours between destination changes to one link |
| `deletedLinkRecoveryDays` | 7 | Days a deleted link can be restored |

- Every member may choose a code, 3-50 letters or digits with single `-` or `_` between them, or leave it blank for a random one. Uppercase is accepted and lowercased.
- A code on the reserved list, or one the blocked codes list matches, is refused with "This code isn't available." The admin is exempt from the blocked list in the app only; reserved codes are refused for everyone. See [blocked codes](configuration.md#blocked-codes).
- A taken code answers "code_taken". A refused code costs no `linksPerUserPerDay`; only a created link does.
- A member's link that the admin deletes cannot be restored by its owner: their deleted list shows "Removed by an admin" with no Restore button, and the API answers 409 `removed_by_admin`. Only the admin can restore it. The admin deleting their own link leaves no such mark. If the owner already deleted the link, the admin's delete adds the mark and keeps the original deletion time.
- The admin is exempt from `linksPerUserPerDay` and `editCooldownHours`. Every link creation and destination edit is still checked; see [Link safety](link-safety.md).
- A link switched off for safety or by the admin is locked: its owner cannot edit, switch on or delete it.
- The admin cannot switch on a link its owner switched off.
- Deleting a link stops it within about 60 seconds and keeps it under Deleted for `deletedLinkRecoveryDays`.
- Then cleanup purges it: destination, owner and all stats go. The code stays as a tombstone and is never reused.
- The admin sees every link under All links (`/api/admin/links`).

## Connected apps

With the MCP connector enabled, a member can let an AI app manage their links. See [MCP connector](mcp.md).

- Connecting: paste `https://mcp.<domain>/mcp` into the app, sign in with Google, check the app's name and domain, and choose Allow.
- The app can create, list, look up, change, pause, delete and restore the member's own links, see the last 7 days of clicks and make QR codes. It only sees and changes the member's own links.
- Limits are in [MCP connector](mcp.md#limits). Link limits apply as in the app, to the admin too.
- Disconnecting: the member opens Account and chooses Disconnect on the app. The app loses access within about a minute.
- The admin can disconnect any app from the member's page, under Apps.
- Blocking or deleting an account disconnects every app.

## Accounts

| Setting | Default | Rule |
| --- | --- | --- |
| `deletedAccountRecoveryDays` | 7 | Days a member can restore an account they deleted |

### Deleting

- "Delete my account" stops the member's links and closes their open invites.
- Signing in within `deletedAccountRecoveryDays` offers "Restore my account".
- The admin can delete a member's account too. An admin deletion cannot be restored by the member.
- After `deletedAccountRecoveryDays`, cleanup purges the account: links and their stats, sign-in records and the member record.
- After the purge the person can be invited again as a new member.

### Blocking

- Blocking is reversible. It stops all of the member's links (410 "link removed") and closes their open invites.
- A block records both the Google account ID and the email. Block records have no expiry.
- An email block applies at sign-in even when Google has not verified that email.
- A blocked person cannot request, be invited, accept an invite or come back.
- The admin can also block an email or a Google account ID with no member behind it.
- A member an email block missed is blocked in full at their next request to the app. Examples: they had joined moments before, or their Google email changed.
- Blocking an account its owner deleted keeps the deletion: the account is still purged, and the block stays after the purge.
- Removing that block never restores the account.
- A restore never goes through while a block exists for the account or its email, even one written at the same moment.

## Cleanup

The schedule `shortlinks-<slug>-cleanup` runs the jobs Lambda `shortlinks-<slug>-jobs` once a day.

| Setting | Default | Rule |
| --- | --- | --- |
| `cleanupHourLocal` | 3 | Hour (0-23) the job starts, in `timeZone` |
| `strangerCleanupDays` | 7 | Age after which a stranger's sign-in record is deleted |

Each run:

1. Deletes sign-in records older than `strangerCleanupDays` of people with no membership, live request or open invite. The admin is never deleted.
2. Deletes expired requests, and the sign-in record of a person whose pending request expired.
3. Marks expired invites and starts their address memory.
4. Purges links and accounts past their recovery window.
5. Resumes blocklist sweeps that did not finish.
6. While `mcpEnabled` is false, deletes every MCP app connection.

- The table pass saves its place and resumes there if the job runs out of time. Stranger cleanup starts over.

## Address key

- The deploy creates the secret `shortlinks-<slug>/address-key` with a random value. The stack keeps it when deleted.
- Invite memory, rejections and member marks store a keyed hash (HMAC-SHA256) of the normalised address, never the address itself.
- Do not delete or rotate this secret. Every stored hash would stop matching.

## Workspace domain

- The user pool has the custom attribute `hd`, mapped from Google's `hd` claim. Invites to Workspace addresses use it.
- A Cognito custom attribute can never be removed.
