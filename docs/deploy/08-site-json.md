# Step 8: Add your site content (optional)

Put your own words and images on the public site, or skip this step for a neutral site.

**Why:** the home, About, terms and privacy pages read your text from this file. · **Time:** 10-30 minutes.

## Needs
- [Step 7: Fill in deploy.json](07-deploy-json.md)

## Do
1. Copy the example. `config/site.json` is git-ignored. With no file, you get a neutral site.

   ```sh
   cp config/site.example.json config/site.json
   ```

2. Replace the sample text. Every top-level key is optional.

   | Key | Holds |
   | --- | --- |
   | `sourceUrl` | An `https://` link to the source code. |
   | `footerNote` | A short footer line. `{heart}` and `{flag:xx}` become a heart and a flag, for a country with a bundled flag. |
   | `socialImage` | An image file name for link previews. The built-in card is 1200×630. |
   | `operator` | `url`, `bio`, `photo` and `socials`. |
   | `home` | `badge`, `headline`, `headlineAccent`, `intro`, `closingHeadline`, `extraFaq` (up to 6). |
   | `about` | `title`, `blocks`, `signature`, `disclaimer`. |
   | `legal` | `terms.independenceExtra`, `terms.extraBlocks`, `privacy.extraBlocks`. |

3. Put any images in `config/site-assets/` and name them in `site.json`.

   | Rule | Limit |
   | --- | --- |
   | Formats | `.png`, `.jpg`/`.jpeg`, `.webp`, `.avif` (lowercase extension; no SVG) |
   | Size | At most 1 MiB each, and 20,000 pixels a side |
   | Count | At most 20 files in the folder |
   | Text | Every image block needs an `alt`; it may be `""` only with `"decorative": true` |

4. To keep the file somewhere else, set `SHORTLINKS_SITE` to its path. The images then go in `site-assets/` next to that file.

- Give each heading in `extraBlocks` a title no other heading on that page uses. A repeat gets `-2`, `-3` and so on added to its link id.
- Images you remove later stay in the website bucket until you delete them by hand:

  ```sh
  aws s3 rm s3://<website-bucket>/site/assets/custom/<file> --profile <profile>
  ```

The full key and block reference is in [Site content](../site-content.md).

## Check
- The file is checked in [step 9](09-install.md) and again at every deploy. A bad value names the field.

---
← [Step 7](07-deploy-json.md) · [Step 8b](08b-blocked-codes.md) →
