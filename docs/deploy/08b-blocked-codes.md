# Step 8b: Add the blocked codes file

Choose which words members cannot use in a custom link code.

**Why:** members may pick their own code, and this list stops offensive names and names that pretend to be a brand or authority. · **Time:** 5 minutes.

## Needs
- [Step 8: site.json](08-site-json.md)

## Do
1. Copy the example. `config/blocked-codes.json` is git-ignored. The file is required: without it the config check and the deploy fail.

   ```sh
   cp config/blocked-codes.example.json config/blocked-codes.json
   ```

2. Add or remove entries under `groups`. Each entry is one of:

   | Entry | Matches a code that |
   | --- | --- |
   | `word` | contains the word |
   | `=word` | is exactly the word |
   | `word*` | starts with the word |
   | `*word` | ends with the word |
   | `a*b` | starts with `a` and ends with `b` |
   | `/re/` | matches the regular expression |

   A regex is also matched against the canonical form of the code, so write `[li]` or `i` for `l` and avoid digits to catch look-alikes.

3. Keep the `credits` entry in the file. The word list in the example comes from a CC BY 4.0 source.

4. To keep the file somewhere else, set `SHORTLINKS_BLOCKED_CODES` to its path.

- Matching ignores case, `-` and `_`, and reads look-alike digits as letters, so `b0mb` matches `bomb`.
- A change applies at the next deploy.

The full syntax is in [Configuration](../configuration.md#blocked-codes).

## Check
- The file is checked in [step 9](09-install.md) and again at every deploy. A missing, empty or invalid file, or a bad entry, stops the deploy and names the problem.

---
← [Step 8](08-site-json.md) · [Step 9](09-install.md) →
