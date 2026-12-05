# Website

How the public pages are built, filled in and served, including placeholders, search settings, analytics and icons.

The pages live in `site/`. Your own words and images come from [Site content](site-content.md). Deploy values come from [Configuration](configuration.md).

## Pages and served paths

| File in `site/` | Served at | Indexed |
| --- | --- | --- |
| `index.html` | `/` | Yes |
| `about.html` | `/about` | Yes |
| `contact.html` | `/contact` | Yes |
| `terms.html` | `/terms` | Yes |
| `privacy.html` | `/privacy` | Yes |
| `404.html` | Unknown short links | No |
| `link-disabled.html` | Disabled short links | No |
| `link-removed.html` | Removed short links | No |

- Files under `site/assets/` are served at `/site/assets/...`. Other paths, apart from `/robots.txt`, `/sitemap.xml` and `/favicon.ico`, are short links.
- `partials/` is inserted into pages and never uploaded on its own.
- `404.html`, `link-disabled.html` and `link-removed.html` carry `noindex`. The first is served with status 404, the other two with 410.
- Text files may be `.html`, `.css`, `.js`, `.svg` or `.txt`. Outside the binary folders, any other type fails the deploy.
- Fonts, brand icons and custom images are uploaded as binary files.

## The `www` redirect

- With `redirectWww`, the deploy adds `www.<domain>` to the certificate and the distribution and creates its DNS records.
- A CloudFront Function answers every `www` request with a 301 to `https://<domain>`, keeping the path and query string.
- The redirect happens before any short-link lookup, so it is never counted as a click.
- `http://www.<domain>` takes two 301s: to `https`, then to the bare domain.
- The query string is rebuilt: repeated keys are grouped, `+` becomes `%20` and a key with no value gains an `=`.

## Placeholders

These work in every uploaded text file except the stylesheet, HTML-escaped.

| Placeholder | Becomes | Example |
| --- | --- | --- |
| `{{SITE_NAME}}` | The domain | `example.com` |
| `{{SITE_LABEL}}` | The domain before the last dot | `example` |
| `{{SITE_TLD}}` | The last dot and what follows | `.com` |
| `{{CONTACT_EMAIL}}` | `contactEmail` | `you@example.com` |
| `{{OPERATOR_NAME}}` | `operatorName` | `Your Name` |
| `{{MAIL_DOMAIN}}` | `<mailSubdomain>.<domain>` | `mail.example.com` |
| `{{APP_HOST}}` | The app's host name | `app.example.com` |
| `{{APP_URL}}` | The app's address | `https://app.example.com/` |
| `{{SOURCE_URL}}` | `sourceUrl` from site content, or the repository URL | `https://github.com/you/repo` |
| `{{SOURCE_REPO}}` | The last part of `{{SOURCE_URL}}` | `repo` |
| `{{DEPLOY_GUIDE_URL}}` | `docs/deploy/README.md` on the `main` branch under `{{SOURCE_URL}}` | `https://github.com/you/repo/blob/main/docs/deploy/README.md` |
| `{{YEAR}}` | The year of the deploy | `2026` |
| `{{INVITE_EXPIRY_DAYS}}` | `limits.inviteExpiryDays` | `3 days` |
| `{{INVITE_MEMORY_DAYS}}` | `limits.inviteMemoryDays` | `90 days` |
| `{{PENDING_REQUEST_DAYS}}` | `limits.pendingRequestDays` | `14 days` |
| `{{REJECTION_COOLDOWN_DAYS}}` | `limits.rejectionCooldownDays` | `30 days` |
| `{{STRANGER_CLEANUP_DAYS}}` | `limits.strangerCleanupDays` | `7 days` |
| `{{DELETED_LINK_RECOVERY_DAYS}}` | `limits.deletedLinkRecoveryDays` | `7 days` |
| `{{DELETED_ACCOUNT_RECOVERY_DAYS}}` | `limits.deletedAccountRecoveryDays` | `7 days` |
| `{{CONTACT_MESSAGE_DAYS}}` | `limits.contactMessageDays` | `90 days` |

Day values are written with a unit. The limits are described in [Configuration](configuration.md#limits).

Top-level pages (the `.html` files directly in `site/`) also take these. Any other `{{...}}` in a page fails the deploy.

| Placeholder | Becomes |
| --- | --- |
| `{{SECTION:<name>}}` | A built-in part of the page, filled from your site content |
| `{{ICON:<name>}}` | A Lucide icon with the CSS classes `size-4` |
| `{{ICON:<name>\|<classes>}}` | A Lucide icon with your CSS classes |
| `{{TOC}}` | A contents list linking every `<h2 id="...">` on the page |
| `{{ANALYTICS_POLICY}}` | `partials/analytics-policy.html`, only with `googleAnalyticsId` |

Section names: `head`, `header`, `footer`, `home-hero`, `features`, `how-to-join`, `faq`, `home-closing`, `about-story`, `about-principles`, `about-built`, `contact-form`, `contact-ref`, `operator-name`, `terms-independence-extra`, `terms-extra`, `privacy-extra`, `privacy-retention`, `privacy-contact`.

- An unknown section or icon name fails the deploy.
- Two `<h2>` headings with the same `id` on a page fail the deploy when `{{TOC}}` is used.

## Agent-ready pages

- With `mcpEnabled` and `mcpPublished`, the site also serves `/mcp`, the public page for the MCP connector. Its code `mcp` is reserved, so no short link can use it. See [MCP connector](mcp.md).
- Every page has a Markdown copy at its path plus `.md`: `/about.md`, `/privacy.md`, and `/index.md` for the home page.
- The Markdown copy leaves out navigation, forms, buttons, `aria-hidden` parts and anything marked `data-md="skip"` (use it for a block the page shows twice, such as a mobile table of contents).
- An agent that asks for a page with `Accept: text/markdown` gets that page's Markdown copy at the same address. Responses carry `Vary: Accept`.
- Each page sends `Link` headers for the sitemap and its Markdown copy. When published, they also point to the API catalog and `/mcp`.
- When published, discovery files are served: `/.well-known/api-catalog`, `/.well-known/mcp/server-card.json`, `/.well-known/agent-skills/index.json` and the skill file under `/.well-known/agent-skills/`.
- `robots.txt` carries `Content-Signal: search=yes, ai-input=yes, ai-train=no`. The setting `allowAiTraining` turns `ai-train` to `yes`.

## Changing the pages

1. Edit the files in `site/`, or your site content.
2. Run `pnpm run deploy`. It uploads the files and clears the CloudFront cache for the site paths.
3. Wait up to about 10 minutes. The redirect function and CloudFront each cache a page for 5 minutes.

| Kind of file | Browser cache |
| --- | --- |
| Text files | `public, max-age=300` |
| Fonts, brand icons, custom images | `public, max-age=604800` |

- The stylesheet `assets/site.css` is built from `site/site.css` at deploy time.
- Site pages are served with `public, max-age=300, s-maxage=300`. `robots.txt` and `sitemap.xml` use 3,600 seconds.

## Search engines

| File | Behaviour |
| --- | --- |
| `/robots.txt` | Allows the five site pages, `/sitemap.xml`, `/favicon.ico` and `/site/`. Blocks `/site/*.html` and everything else. Points to the sitemap. |
| `/sitemap.xml` | Lists the five pages on the bare domain, never short links. Adds a `lastmod` date to a page when one is known. |

- Each indexed page declares its canonical address on the bare domain.
- `lastmod` is the last Git commit to the page, `lib/site/` or `site/site.css`.
- For `/` and `/about`, a later change to `config/site.json` moves it forward.
- Pages share a social card and carry Open Graph and Twitter card tags. Set `socialImage` in [Site content](site-content.md#top-level-keys) to replace the built-in 1200×630 card.
- Pages carry JSON-LD data: breadcrumbs on every indexed page, and site, organisation, source code and FAQ entries on the home page.
- About adds a person entry when `operator` is set.
- After the first deploy with `www` redirected to the bare domain, ask your search console to re-index the site.

## Analytics

- With `googleAnalyticsId` set, every indexed page loads `site/assets/consent.js`. The error pages do not.
- `consent.js` loads Google Analytics 4 with Google Consent Mode.
- Analytics storage and all advertising storage start denied. Advertising stays denied.
- Analytics storage is granted only when the visitor clicks Accept on the banner. Later visits restore that saved choice.
- The choice is kept in the browser's `localStorage` under the key `consent-analytics`.
- The footer's "Cookie settings" button reopens the banner.
- Remove `googleAnalyticsId` and deploy to turn off analytics, the banner and the privacy page's analytics section.
- Short-link redirects and the app are not tracked. See [Privacy](privacy.md).

## Icons

- Brand icons are in `site/assets/brand/`: `favicon.ico`, `favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` and `social-card.png`.
- The web manifest `site.webmanifest` is generated from the domain at deploy time.
- `/favicon.ico` redirects to `/site/assets/brand/favicon.ico`.

To re-render the icons:

1. From the repository root, run `pnpm run icons svg <dir>` with an existing `<dir>`. It writes SVG sources there and rewrites `favicon.svg`.
2. Render each SVG to a PNG of its size with any SVG renderer, and save the 16, 32 and 48 pixel sizes in `<dir>` as `16.png`, `32.png` and `48.png`.
3. Run `pnpm run icons ico <dir>` to pack `favicon.ico` from them.
