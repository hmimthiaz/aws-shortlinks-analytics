# Site content

Every key and block type you can put in `config/site.json`, with its limits.

Your words and images for the home, About, terms and privacy pages live in one private file. For the step-by-step setup, see [Step 8](deploy/08-site-json.md). For placeholders, SEO and icons, see [Website](website.md).

## The file

- `config/site.json` is git-ignored. Start from `config/site.example.json`.
- Set `SHORTLINKS_SITE` to use another path. The images then go in `site-assets/` next to that file.
- With no file, the site is neutral. Every top-level key is optional; a block, FAQ item or social entry has its own required fields.
- Unknown keys fail the check. Any bad value stops the synth and names the field.
- Feature cards, How to join and the product picture follow the product's settings, not this file.

## Text rules

Fields marked "inline" take light formatting.

| Syntax | Result |
| --- | --- |
| `**bold**` | Bold text |
| `*italic*` | Italic text |
| `[label](url)` | A link |

- A link target is `https://...`, a `/path` or `mailto:you@example.com`. Anything else fails.
- Links to other sites open in a new tab.
- Text is trimmed and may not be empty.

## Top-level keys

| Key | Limit | Notes |
| --- | --- | --- |
| `sourceUrl` | `https://` URL, 2,000 characters | Source code link. Defaults to the repository URL in `package.json`. |
| `footerNote` | inline, 200 characters | `{heart}` and `{flag:xx}` become a heart and a flag. A country code with no bundled flag fails the check. |
| `socialImage` | image file name | Link-preview image. Needs a file in `config/site-assets/`. Without it, the built-in card is used. |

## `operator`

| Key | Limit | Notes |
| --- | --- | --- |
| `operator.url` | `https://` URL, 2,000 characters | The operator's website. |
| `operator.bio` | inline, 160 characters | One short line. |
| `operator.photo` | image file name | Needs a file in `config/site-assets/`. |
| `operator.socials` | 1-11 entries | Each entry is one link. |
| `operator.socials[].network` | one of the networks below | Required in each entry. |
| `operator.socials[].url` | `https://` URL, 2,000 characters | Required in each entry. |

Networks: `linkedin`, `github`, `x`, `instagram`, `facebook`, `youtube`, `threads`, `bluesky`, `mastodon`, `medium`, `website`.

## `home`

| Key | Limit |
| --- | --- |
| `home.badge` | inline, 120 characters |
| `home.headline` | inline, 120 characters |
| `home.headlineAccent` | inline, 120 characters |
| `home.intro` | inline, 2,000 characters |
| `home.closingHeadline` | inline, 120 characters |
| `home.extraFaq` | 0-6 entries |
| `home.extraFaq[].q` | inline, 120 characters |
| `home.extraFaq[].a` | inline, 1,000 characters |

## `about`

| Key | Limit |
| --- | --- |
| `about.title` | inline, 120 characters |
| `about.blocks` | at most 40 blocks |
| `about.signature` | inline rules, 120 characters; shown as plain text |
| `about.disclaimer` | inline, 300 characters |

## `legal`

| Key | Limit |
| --- | --- |
| `legal.terms.independenceExtra` | inline, 2,000 characters |
| `legal.terms.extraBlocks` | at most 40 blocks |
| `legal.privacy.extraBlocks` | at most 40 blocks |

- `legal.terms` and `legal.privacy` group the keys of each page.
- Headings in `extraBlocks` also appear in that page's "On this page" list.
- Give each heading a title not used by a built-in heading on the same page.
- A heading whose link target is taken gets `-2`, then `-3` and so on, and is listed again.

## Blocks

Used in `about.blocks`, `legal.terms.extraBlocks` and `legal.privacy.extraBlocks`. Each block has a `type`. Extra fields fail the check.

| Block | Fields | Limits |
| --- | --- | --- |
| `paragraph` | `paragraph.text` | inline, 2,000 characters |
| `heading` | `heading.text` | inline, 120 characters |
| `image` | `image.src`, `image.alt`, `image.decorative`, `image.caption`, `image.width` | see below |
| `quote` | `quote.text`, `quote.cite` | text inline, 2,000 characters; cite plain, 120 characters, optional |
| `list` | `list.items` | 1-20 items, each inline, 2,000 characters |
| `timeline` | `timeline.items[]` | 1-8 items, fields below |
| `callout` | `callout.title`, `callout.text` | title inline, 120 characters; text inline, 2,000 characters |
| `button` | `button.label`, `button.href` | label plain, 60 characters; href is `https://`, `/path` or `mailto:` |

### `image` fields

| Field | Rule |
| --- | --- |
| `image.src` | File name in `config/site-assets/`. Required. |
| `image.alt` | Up to 200 characters. Required, and may not be empty unless `image.decorative` is `true`. |
| `image.decorative` | `true` marks the image as decoration. Optional. |
| `image.caption` | Inline, 200 characters. Optional. |
| `image.width` | `text` or `full`. Defaults to `text`. |

### `timeline` item fields

| Field | Rule |
| --- | --- |
| `timeline.items[].date` | Plain text, 40 characters. Required. |
| `timeline.items[].title` | Inline, 120 characters. Required. |
| `timeline.items[].text` | Inline, 2,000 characters. Optional. |
| `timeline.items[].highlight` | `true` marks the item. Optional. |

## Images

Image keys are `socialImage`, `operator.photo` and `image.src` in any block. They are not in the example file, because they need files you add.

| Rule | Limit |
| --- | --- |
| Folder | `config/site-assets/` |
| Name | Starts with a letter or digit; letters, digits, `.`, `_` and `-`; up to 100 characters before the extension |
| Formats | `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif` with a lowercase extension; no SVG |
| Size | At most 1 MiB each |
| Dimensions | At most 20,000 pixels a side |
| Count | At most 20 files in the folder |
| Content | Must be a readable image of its type |

- A missing file, an oversize file or an unreadable image fails the check and names the field.
- Images are uploaded to `site/assets/custom/` in the website bucket.
- `socialImage` is best at 1200×630.
- Images you remove stay in the bucket until you delete them by hand. Pages cached for up to 5 minutes keep working.

```sh
aws s3 rm s3://<website-bucket>/site/assets/custom/<file> --profile <profile>
```
