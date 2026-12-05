# MCP connector

An optional connector that lets members manage their own short links from an AI app such as Claude or ChatGPT. The app talks to `https://mcp.<domain>/mcp` over the Model Context Protocol (MCP).

## What it is and is not

- It is a second way into the members' app. A member signs in with Google, allows one app, and the app can then use eight tools on that member's links.
- It acts as the signed-in member and only sees their own links.
- It does not read click logs, send email, manage members or invites, or change settings.
- It does not replace the app. Everything it can do is also possible in the app.
- It is off by default.
- Apps show it as "<domain> URL shortener" (server title, protected resource name and server card); its technical name stays `aws-shortlinks-analytics`.

## Two switches

| Setting | What it does |
| --- | --- |
| `mcpEnabled` | Provisions the connector: the `mcp.<domain>` host, its Lambda, table and OAuth endpoints. |
| `mcpPublished` | Publishes it: the public `/mcp` page, discovery files and `Link` headers. The app's Connected apps screens appear as soon as `mcpEnabled` is true. |

- Provision first, check the edge, then publish. See [Configuration](configuration.md#mcp-connector) and the [Deploy guide](deploy/README.md).
- `mcpPaused` stops the Lambda at once; the public page says so.
- Apps running inside a web page are refused: a request with an `Origin` header other than `https://mcp.<domain>` gets 403 `forbidden_origin`. Desktop and command-line apps send no `Origin`.
- With `mcpPricingPlan: "free"`, the edge checks only the JWT's header, shape, audience and expiry. CloudFront has no KeyValueStore on the Free plan.
- With `mcpPricingPlan: "pro"`, the edge also checks the JWT's HS256 signature with the key from the KeyValueStore. Until the owner writes the key, `/mcp` is refused at the edge (fail closed).
- On every plan the edge's 401s carry `www-authenticate`. The Lambda's own 401 does not, because the Function URL renames it; apps find the sign-in through the well-known metadata.
- The Lambda always checks the token and the live connection itself.

## How a member connects

1. The member pastes `https://mcp.<domain>/mcp` into the app.
2. The app finds the sign-in endpoints on `mcp.<domain>` (`/.well-known/oauth-authorization-server`) and registers itself (`/oauth/register`), or names its own metadata document, an `https` `client_id` URL of at most 512 printable ASCII characters (longer or non-ASCII is refused, which keeps the access token under 2,048 characters).
   Its return addresses must be `https`, or `http` on `localhost` or `127.0.0.1` with or without a port; no user name or fragment. A loopback address matches at any port (RFC 8252), with the host, path and query exactly as registered.
3. The app sends the member to `/oauth/authorize` on `mcp.<domain>`. That page keeps the request for 10 minutes and redirects to `/connect` on `app.<domain>`.
   A malformed request (wrong response type, scope or resource, a missing or `plain` PKCE challenge, or a `state` over 1,024 characters) gets an error page on `mcp.<domain>` before any app lookup or count, not an OAuth error redirect, so the sign-in host never forwards a visitor to an address its owner chose (RFC 9700 §4.11.2).
4. The member signs in with Google on `app.<domain>` if needed. Only members can connect apps.
5. The `/connect` screen shows the app's name and domain and what it can do. The member chooses Allow or Deny.
6. On Allow, the member returns to the app with a one-time code. The app exchanges it at `/oauth/token` for an access token (1 hour) and a refresh token (30 days, replaced at every use). The access token is a signed JWT (HS256, RFC 9068 claims: `iss`, `sub`, `aud`, `exp`, `iat`, `jti`, `client_id`, plus `grant_id`); its header must be exactly `{"alg":"HS256","typ":"at+jwt"}`. It carries no email, name or Google account ID: `sub` is a per-member pseudonym (an HMAC of the Google account ID under the token key), the same on every connection of that member. The refresh token is a random secret checked against the database. The sign-in response carries `iss` (RFC 9207).

- A member holds at most `limits.mcpConnectionsPerMember` apps at once.
- Disconnecting, blocking or deleting the account ends access within about a minute.

## Tools

| Tool | What it does |
| --- | --- |
| `create_link` | Creates a link with a random code, or the optional `code` you give (3-50 letters, digits, single `-` or `_`). The destination is checked for safety first. |
| `list_links` | Lists the member's links, newest first, 25 per page, with optional status, text and deleted filters. |
| `get_link` | Returns one link by code. |
| `update_link` | Changes the destination, or pauses or resumes the link. |
| `delete_link` | Deletes a link. It can be restored until `restoreUntil`. |
| `restore_link` | Restores a deleted link inside its recovery window. A link the admin removed shows `removedBySite: true`, has no `restoreUntil` and cannot be restored. |
| `link_stats` | Clicks per day for the last 7 days, with top countries, referrers and devices. |
| `get_link_qr` | The link's QR code as an SVG file. |

## Limits

| Setting | Default | Meaning |
| --- | --- | --- |
| `limits.mcpCallsPerMemberPerMinute` | 20 | Tool calls per member per minute; best effort, per Lambda instance. |
| `limits.mcpCallsPerMemberPerHour` | 100 | Tool calls per member per local clock hour. |
| `limits.mcpCallsPerMemberPerDay` | 200 | Tool calls per member per local day. |
| `limits.mcpStatsCallsPerMemberPerDay` | 50 | `link_stats` calls per member per day. They also count in the daily total. |
| `limits.mcpCallsPerDay` | plan default | Tool calls per day for the whole site: 20,000 on `free`, 50,000 on `pro`, unless set. |
| `limits.mcpConnectionsPerMember` | 3 | Apps one member can have connected. |
| `limits.mcpRegistrationsPerDay` | 100 | Valid app registrations per day, whole site. |
| `limits.mcpAuthorizeRequestsPerDay` | 2,000 | Sign-in starts per day, whole site: valid ones, and any that must fetch an app's client document. |
| `limits.mcpTokenRequestsPerDay` | 20,000 | Token requests for a real, unexpired code or connection, per day, whole site. A refused request keeps the code usable. Revoking an app's own connection is never refused. |
| `limits.mcpTokenRequestsPerGrantPerHour` | 30 | Token requests per connection per hour. |

- Other requests on a connection (handshake, tool lists, pings) are limited to 30 a minute per connection, per Lambda instance.
- Link limits are the app's, and they apply to the admin too: `linksPerUserPerDay`, `editCooldownHours`, the safety check limits and the recovery window. See [Members](members.md#links) and [Link safety](link-safety.md).
- `create_link` with a `code` follows the same rules as the app, except the admin has no exemption: MCP always acts as a member, so the blocked codes list applies to everyone. A refused code answers "This code isn't available." and costs no daily link quota. See [blocked codes](configuration.md#blocked-codes).
- A call over a limit gets a plain message with the time to try again. It is not an error of the server.

## Cost guards

- Each tool call costs two table writes at most: one per-member counter and one site counter.
- `mcpTableMaxWritesPerSecond` and `mcpTableMaxReadsPerSecond` set table throughput targets. They are best effort, not a hard stop.
- `mcpReservedConcurrency` caps how many calls run at once and keeps the connector from using the account's other Lambda capacity.
- The edge refuses a request without a well-formed, unexpired token before it reaches the Lambda.
- The WAF limits each address to `mcpWafRateLimitPer5Min` requests in 5 minutes. On Pro it also limits `/oauth/*` to `mcpOauthWafRateLimitPer5Min`.
- An alarm fires when invocations reach `mcpInvocationsAlarmPer5Min` in 5 minutes.

## Failure modes

| What fails | What happens |
| --- | --- |
| The MCP Lambda is down or paused | Apps get an error. Short links, the website and the members' app keep working: they run on their own Lambdas. |
| A request lacks the origin header CloudFront adds | The Lambda answers 403. Only CloudFront can reach it. |
| The counter table reaches its throughput target | Calls answer "Busy, try later." and the app can try again. |
| Google Web Risk is unreachable | `create_link` and `update_link` with a new destination answer that the link could not be checked, and nothing is saved. Reads still work. |
| The origin secret is rotated | The Lambda accepts the old and the new version while CloudFront moves; set `mcpOriginSecretVersionId` and deploy. See [Operations](operations.md). |

## Hard to reverse

- The public address `https://mcp.<domain>/mcp` and the OAuth endpoints under it. Apps store them. Changing `subdomains.mcp` after members connect breaks every connection.
- The refresh-token format. Connections hold one; changing it signs every app out.
- The code `mcp` is reserved. A link already using it must be deleted and purged before `mcpEnabled` can turn on.

## Related

- [Configuration](configuration.md): every `mcp*` setting.
- [Deploy guide](deploy/README.md): provisioning and publishing, step by step in [Step 21](deploy/21-mcp.md).
- [Privacy](privacy.md#connected-apps): what is stored.
