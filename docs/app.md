# App

How people sign in to `app.<domain>`, how sessions work, and what the app shows: names and pictures, look, QR codes, lists and search.

## Sign-in

- Sign-in is Google only, through the Cognito user pool and its hosted domain `auth.<domain>`. There are no passwords.
- The app uses the authorization code flow with PKCE and asks Google for `openid`, `email` and `profile`.
- The admin is the one Google account whose verified email equals `adminEmail` and whose Google account ID equals `adminGoogleSub`.
- An account with the admin email but a different Google account ID sees its ID in the app; the first-deploy steps are in [Admin sign-in](deploy/13-admin-sign-in.md).
- Everyone else is a stranger until they join; see [Members](members.md).
- With `subdomains` set, the hostnames use your labels instead of `app` and `auth`; see [Configuration](configuration.md#domain-and-names).

## Sessions

| Item | Value |
| --- | --- |
| Where the tokens live | `HttpOnly` cookies only; page script never sees a token |
| ID token | 1 hour; a request that finds it expired renews it from the refresh token and retries |
| Refresh token | 7 days; a sign-in lasts at most this long |
| Sign-in cookie (state and PKCE verifier) | 10 minutes |

- Signing out tries to revoke the refresh token at Cognito, clears both cookies even if that fails, and ends the Cognito session.
- A failed sign-in returns to the start page; the reason is logged, never shown.
- To change the Google client secret, see [Operations](operations.md#google-client-secret).

## Names and pictures

- Cognito maps Google's name and picture to the user pool's standard `name` and `picture` attributes at every sign-in.
- The app stores them on the member record, and on a pending request, from the newest sign-in.
- Names are cleaned of hidden characters and capped at 100 characters.
- Pictures are kept only when the address is `https://` on a `*.googleusercontent.com` host, at most 2048 characters.
- The browser loads the picture from Google with no referrer, and shows initials if it fails. The image is never copied.

Where they appear:

| Who | Sees |
| --- | --- |
| Members and the admin | Their own name and picture in the header and on the Account page |
| Admin | Names and pictures on Members, Requests and Blocked people, and each member's "invited by" |
| Admin, on an accepted invite | The email and name of the person who joined |
| Member, on an accepted invite | Only the name of the person who joined, while they are an active member. Never their email or Google account ID. |

## Connected apps

Shown whenever the MCP connector is enabled, published or not, so connections made while verifying or after unpublishing stay visible and revocable. See [MCP connector](mcp.md).

- `/connect?request=<id>`: where an app's sign-in ends. It names the app and its domain, lists what it can and cannot do, and offers Allow or Deny. Only members can use it; a request expires after 10 minutes.
- Account has a Connected apps card. Each app shows its name, domain, when it connected and when it was last used, with a Disconnect button. The card says how many apps one member can hold and links to the public `/mcp` page once MCP is published.
- The admin's page for a member has a Connected apps tab with the same list, so the admin can disconnect an app.
- A disconnected app loses access within about a minute and can connect again later.

## Look

- The app uses the site's look, with its own daisyUI themes `dxb-light` and `dxb-dark`.
- The Inter font ships with the app at `/fonts/inter-latin.woff2`; the page's CSP allows fonts from the app's own origin only.
- Appearance in the user menu is System (follows the device), Light or Dark.
- The choice is saved in the browser's local storage only; where storage is blocked, it lasts for the page.

## QR codes

- Each short link has a QR code for `https://<domain>/<code>`, drawn in the browser.
- It downloads as PNG or SVG.
- A scan opens the short link, so it counts as a click like any other visit; see [Click analytics](click-analytics.md).

## Lists and search

- Lists show up to 25 items at a time, newest first, with "Load more".
- All links (admin) reads every link through the index `gsi2` (`gsi2pk = LINK`, `gsi2sk = <createdAt>#<code>`).
- Search and filters run on the server over every item, not only the loaded rows.
- A search term is 2 to 100 characters, matched in lower case.
- One page reads at most 5 batches of 100 items. With no match found yet, the list offers "Keep searching".
- A member's own Invites page loads 100 invites at a time, with no search or filters.

| List | Searches | Filters |
| --- | --- | --- |
| My links, All links, a member's links | Code and destination | Link state; My links has a separate Deleted page |
| Requests | Email, Google account ID, reason, name | Pending, Rejected |
| Members | Email, Google account ID, name | Active, Blocked, Deleted; how they joined |
| Blocked people | Email, Google account ID, reason | Email or Google account ID |
| A member's invites (admin) | Address as typed, while the invite is waiting | Waiting, Accepted, Expired |

## Changes reach visitors

- The redirect function caches each link and each owner's status for 60 seconds, and CloudFront keeps the answer no longer than that.
- So an edit, a switch-off, a delete or a block reaches visitors within about 60 seconds.
