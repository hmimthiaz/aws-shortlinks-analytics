# Changelog

Every notable change to this project, newest first.

The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.0] - 2026-12-05

Upgrading: copy `config/blocked-codes.example.json` to `config/blocked-codes.json` before you deploy; synth stops without it.

### Added

- `limits.requestDigestEveryHours` (`false`, 2, 4 or 6): repeat the join-request email every that many hours from `requestDigestHourLocal`. The default `false` keeps one email a day.
- Every member may choose a custom link code, in the app and with the MCP `create_link` tool (optional `code`). A code that is reserved, on the blocked list or taken is refused with "This code isn't available." or `code_taken`; a refusal costs no daily link quota. The admin is exempt from the blocked list in the app only; MCP always applies it.
- A required `config/blocked-codes.json` (copy `config/blocked-codes.example.json`; path override `SHORTLINKS_BLOCKED_CODES`): words members cannot use in a code, matched ignoring case, `-` and `_` and with look-alike digits read as letters. Synth fails if the file is missing, empty or invalid; the app and MCP Lambdas read it at cold start and fail closed. New deploy guide step 8b and a Configuration section. The example list uses LDNOOBW under CC BY 4.0.
- A contact topic, "Offensive or fake name", that asks for the short link like "Harmful link" and shows the same quick action in the admin Messages screen.

### Security

- `/oauth/authorize` answers a malformed request with an error page instead of redirecting to the app's return address, so anyone who registers an app can no longer use the MCP host as an open redirector. The request is refused before any app lookup, sign-in count or metadata fetch.
- A member's link that the admin deletes can no longer be restored by its owner: the owner's deleted list shows "Removed by an admin" with no Restore button, the API answers `removed_by_admin`, and MCP shows `removedBySite: true` with no `restoreUntil`. If the owner deleted the link first, the admin's delete still adds the mark. Links deleted before this release carry no mark and stay restorable until their window ends.
- An email block now applies at sign-in even when Google has not verified the email.
- Restoring a self-deleted account now fails if a block exists for the account or its email, checked in the same write.

## [1.2.0] - 2026-12-05

### Added

- Operations notes for the MCP connector: alarms, pausing, rotating its token key and origin secret, and turning it off. The MCP docs say the Lambda's own 401 carries no `www-authenticate` on any plan, because the Lambda Function URL renames it; apps find the sign-in through the well-known metadata.
- Owner guide step 21 for the MCP connector: provision unpublished, subscribe the plan, write the edge key, verify, then publish. To move a Free distribution to Pro, change the plan in the console first, then set `mcpPricingPlan` to `"pro"` and deploy, then write the edge key at once.
- Every public page has a Markdown copy at `/<page>.md` (`/index.md` for home); pages send `Link` headers for the sitemap, the Markdown copy and, once MCP is published, the API catalog and MCP page.
- Home page cards for QR codes and, once MCP is published, AI apps; the "Yours to control" card shows Delete instead of QR.
- An optional MCP connector at `https://mcp.<domain>/mcp`, named "<domain> URL shortener": members connect Claude, ChatGPT and other MCP apps with Google sign-in and manage only their own links through eight tools, under per-member and site-wide limits. Off by default (`mcpEnabled`); its own stacks `McpEdge` and `Mcp`. The app's Connected apps screens (Account card, the Apps tab on an admin's member page) show whenever `mcpEnabled` is true; the Account card links to `/mcp` once it is published.
- Apps that register a loopback return address without a port, such as Codex, can connect; the address matches at any port, with the same host, path and query.
- While MCP is off (`mcpEnabled: false`), the daily cleanup deletes every app connection, so turning it back on starts with none.
- A public `/mcp` page, built only when MCP is published (`mcpPublished`): two numbered steps (copy the address, then add it to your app, with one tab per app), what it can and can't do side by side, and Limits with the per-member limits and where to disconnect. Copy buttons on the address and the Claude Code command (`site/assets/copy.js`, loaded only there) stay hidden without JavaScript and select the text if the clipboard refuses. Terms and Privacy mention the connector, and the footer, top navigation and phone menu link its page, when it is published.
- Once MCP is published, the site publishes an API catalog (RFC 9727), an MCP server card and an Agent Skills index under `/.well-known/`.
- Settings for the optional MCP connector, off by default: `mcpEnabled`, `mcpPublished` (publishes the page and discovery files only after the owner verifies the edge), `mcpPricingPlan` (`free` or `pro`), `mcpPaused`, `subdomains.mcp`, `limits.mcp*` and sizing settings; and `allowAiTraining` for robots.txt.

### Changed

- `mcp` is a reserved short code. An existing `mcp` link keeps working while MCP is off; turning MCP on is refused until it is deleted and purged.
- robots.txt carries `Content-Signal: search=yes, ai-input=yes, ai-train=no` (setting `allowAiTraining`), allows each page's Markdown URL and, once MCP is published, the discovery files.

### Fixed

- On the public pages, code inside a code box no longer gets a second box of its own.
- On a phone, tab bars scroll sideways instead of wrapping.
- The admin's own row under Members opens Account instead of a member page that could not load.
- A member who opens an admin page, the Blocklist included, sees Access denied instead of the page or My links.

## [1.1.0] - 2026-12-04

### Added

- `www.<domain>` answers with a 301 to `https://<domain>`, keeping path and query; setting `redirectWww`, default `true` (#16).
- Short links pass the visitor's five standard `utm_*` tags on to the destination; the destination's own tags win; setting `passUtmTags` (#16).
- The public pages declare canonical URLs; `/sitemap.xml` lists them and `robots.txt` points to it (#16).
- The app shows members' Google name and picture, with initials when there is no picture (#16).
- Every app list except a member's own Invites has server-side search, a filter, counts where relevant and Load more, with its state in the URL (#17).
- Links keep a lifetime click count, and the link page offers a QR code with PNG and SVG downloads (#17).
- A System, Light and Dark appearance setting in the app (#17).
- A redesigned public site: home, About, Contact, Terms and Privacy pages, filled from an optional `config/site.json` (#18).
- Open Graph and Twitter tags, JSON-LD, a default share card, a favicon and app icons (#18).
- A contact form at `POST /api/contact` with reCAPTCHA Enterprise, daily caps and an optional WAF rate rule (#18).
- An admin Messages inbox with topic filter, search, read and unread, delete and an unread badge (#18).
- Setting `appPricingPlan`: on `pro` or `payAsYouGo`, the app distribution writes access logs without IPs, cookies or query strings (#19).
- Optional setting `stackSlug` sets the `shortlinks-<slug>` prefix of stack and resource names; set it once and never change it (#19).
- My links tabs show Active and Deleted counts, and Account shows "Member since" (#19).
- Invite and welcome emails are sent as HTML in the site's look, with a plain-text copy and no remote images (#21).
- `pnpm mail:test [address]` sends a sample invite and welcome for checking in mail apps (#21).
- The admin gets a member record, `via: admin`, on the first sign-in without one.
- A step-by-step deploy guide in `docs/deploy/` and topic pages in `docs/` for each part of the project.
- The example config files show every setting except image ones, and tests check they stay complete.
- The OpenSSF Best Practices passing badge in the README (#11).

### Changed

- An address that belongs to a member refuses every invite with 409; a blocked member's address keeps the generic refusal (#16).
- `domain` must be the bare domain (#16).
- The app uses Tailwind 4 and daisyUI 5, with a sidebar shell and one list layout on every screen (#17).
- All links reads the new index `gsi2` instead of scanning the table; the app Lambda no longer has `dynamodb:Scan` (#17).
- The app takes the site's look: its own light and dark themes, the Inter font, pill buttons and a footer (#20).
- Sign-in and member-state screens share one layout and show dates in the visitor's time zone (#20).
- Every email the app sends has the domain as its sender name; the contact notice and admin alerts say what happened and where to act (#21).
- The sign-in page and the refused-invite request screen use clearer wording (#22).
- The public site's headlines and feature cards use plain wording.
- `pnpm run gate` and CI run knip and fail below a test coverage floor (#15).
- Every synth runs cdk-nag (AwsSolutions); each acknowledged finding carries a written reason (#14).
- Stacks are torn down in the order logs, admin, app, edge (#19).
- Dependabot waits 7 days before proposing a new GitHub Actions release (#13).

### Fixed

- The WAF blocked-requests alarm reads the web ACL's metric name, so it can fire.
- The admin's delete dialog no longer says the member can restore the account.
- The members filter lists "Joined any way" once.
- The site's Run your own links open the deploy guide instead of the README.
- Expired join requests no longer count as pending and can no longer be rejected (#17).
- Links the stats job has not counted yet show 0 clicks (#17).
- Deleting a message no longer reports an error (#19).
- Purge reads a link's stats with a consistent read, so a day total written shortly before purge cannot survive (#19).
- The Messages badge counts every unread message, not only the newest 100 (#19).
- Dialogs close when the page changes, and a message with an unparseable short link opens again (#19).
- The light theme's red is `#be123c`, which passes 4.5:1 contrast on its pale background (#20).
- A saved dark theme no longer flashes light before the page loads (#22).

### Security

- A member's invite list no longer carries the Google account ID of the person who joined.
- Alert SNS topics deny publishing without TLS (#14).
- The redirect access-log Firehose stream is encrypted at rest (#14).
- The stats state machine logs every state transition, without execution data (#14).
- CI lints GitHub Actions workflows with actionlint and zizmor; the Scorecard workflow's top-level permissions narrow to `contents: read` (#13).
- The logs stack test matches the role's trust principal exactly, closing a CodeQL alert (#12).
- Site HTML handling strips tags until stable and escapes backslashes, closing CodeQL alerts (#18).
- HTML emails escape every value and use the inviter's name only when it looks like a plain name (#21).
- The app's security policy adds only the Google picture host to `img-src` and `font-src 'self'` (#16, #20).

### Removed

- The upgrade scripts `migrate:phase6`, `backfill:search` and `backfill:member-addr`.
- Code for data from before these releases: links without an owner, members without an address mark, `disabledReason`.
- The member origin `via: migration` and its badge in the app.
- The README's "Upgrading an existing deployment" guide. 1.1.0 is the baseline: install it fresh.

## [1.0.0] - 2026-12-03

First release: an invite-only URL shortener with click analytics, deployed to your own AWS account and domain with AWS CDK.

### Added

- Short links on your domain with cached redirects; disabled links answer 410, and removed codes are never reused.
- Click analytics: CloudFront access logs without IP addresses land in S3 as Parquet; a scheduled Athena pipeline writes daily totals per link.
- The app at `app.<domain>` with Google sign-in through Amazon Cognito.
- Members create, edit, disable and delete their links and see their stats.
- The admin also manages all links, members, requests, blocks and the blocklist.
- Invite-only membership with per-member invite slots and Gmail and Google Workspace matching.
- Requests to join with a daily digest, blocks by Google account or email, and account deletion with a recovery window.
- Link safety: an isolated fetcher follows every destination through its redirects and checks it against Google Web Risk and a site blocklist.
- A nightly re-check of recently clicked links; checks fail closed and are rate-limited.
- Email through Amazon SES with DKIM: invites, approvals, the request digest and admin alerts, with bounce handling.
- Privacy: no visitor IPs stored, no member email addresses or Google IDs in logs.
- A privacy page generated from the deployment's settings.
- A security policy in `SECURITY.md` with private reporting, and contribution notes in `CONTRIBUTING.md`.
- CI runs typecheck, lint, the test suite and a CDK synth; Gitleaks and CodeQL scan every change.

[Unreleased]: https://github.com/hmimthiaz/aws-shortlinks-analytics/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/hmimthiaz/aws-shortlinks-analytics/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/hmimthiaz/aws-shortlinks-analytics/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/hmimthiaz/aws-shortlinks-analytics/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/hmimthiaz/aws-shortlinks-analytics/releases/tag/v1.0.0
