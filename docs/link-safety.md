# Link safety

How each destination is checked before a link goes live, the daily caps on checks, the blocklist, the nightly re-check and rotating the Web Risk key.

## The check

Every link create and every destination edit runs these steps in order.

1. The destination rules refuse anything that is not `http` or `https`, has a username or password, exceeds 2048 characters, or points at `<domain>` or its subdomains.
2. The fetcher Lambda `shortlinks-<slug>-fetcher` follows the redirect chain and collects every address it visits.
3. Each collected address is matched against the blocklist.
4. Each distinct address, query string included, goes to the Google Web Risk Lookup API (`uris.search`) for malware, social engineering and unwanted software.

A link is saved only when all four steps pass.

### What the fetcher does

- It sends GET requests, never reads the response body and keeps no cookies.
- It identifies itself as `<domain>-link-check/1.0 (+https://<domain>/)`.
- It uses ports 80 and 443 only.
- It requires every DNS answer to be a public address, then pins the connection to the address it checked.
- Private, loopback, link-local, multicast and other reserved ranges are refused, for IPv4 and IPv6.
- Its role has no AWS permissions beyond writing its own logs.

### Outcomes

| Situation | Result |
|---|---|
| Destination cannot be reached (timeout, DNS failure, connection error) | Allowed, after the addresses collected so far pass the blocklist and Web Risk |
| A hop is not allowed (bad scheme, credentials, own domain, other port) | Refused |
| A hop resolves to a non-public address | Refused |
| More than `maxRedirectHops` redirects | Refused |
| Address matches the blocklist | Refused |
| Web Risk lists an address | Refused |
| Web Risk cannot be reached or answers an error | Refused with "Couldn't check this link right now. Try again." (HTTP 503) |

Each link stores `redirectChain` (host and path only, never query strings) and `lastCheckedAt`.

### Settings

| Setting | Default | Meaning |
|---|---|---|
| `maxRedirectHops` | 5 | Redirects followed before the link is refused |
| `fetchTimeoutMs` | 2000 | Time allowed for each hop |
| `checkBudgetMs` | 8000 | Time allowed for following the redirects; Web Risk calls come after |
| `webRiskTimeoutMs` | 2000 | Time allowed for each Web Risk call |

Allowed ranges and cross-checks between these values are in the [configuration reference](configuration.md). For the Lambda concurrency this check uses, see [reserved concurrency](deploy/17-reserved-concurrency.md).

## Daily caps

Web Risk calls are capped per day so a runaway client cannot exceed Google's free tier.

| Setting | Default | Meaning |
|---|---|---|
| `linkChecksPerDay` | 3000 | Web Risk calls a day for the whole site, admin included |
| `recheckChecksPerDay` | 1000 | Part of `linkChecksPerDay` kept for the nightly re-check |
| `linkChecksPerMemberPerDay` | 150 | Web Risk calls a day for one person |
| `checkLockSeconds` | 30 | Lock that allows one running check per person |

- Link creates and edits draw on the site total minus the re-check share. The re-check draws on its own share.
- Each check reserves `maxRedirectHops` + 1 calls and returns the calls it did not use.
- At a limit, checks are refused with "Daily limit reached. Try again tomorrow." until the next day in `timeZone`.
- The admin is notified once per local day, at the first limit reached. With `emailsEnabled` off, no email is sent. See [email](email.md).
- A second check by the same person while one runs is refused with "Another link check is running. Try again in a moment."
- Config validation requires `linkChecksPerDay` x 31 to stay at or below 100,000, Google's free monthly allowance.

## Blocklist

The Blocklist page in the app holds addresses that are refused. Add an entry when a report names a fake or abusive domain.

| Entry kind | Blocks |
|---|---|
| Domain | That host and everything under it, never a parent or sibling |
| Address | That page and every path below it |

- Address matching ignores the query, the fragment, `http` against `https`, and a leading `www.`.
- An address entry for `/abc123` does not block `/abc1234`.
- Public suffixes such as `com` or `co.uk` are refused.
- `<domain>` and its subdomains are refused.
- Platform suffixes such as `github.io` ask for a confirmation, because every site under them would be blocked.

### Adding and removing entries

- Adding an entry shows a draft with the number of existing links it would disable. A background job counts them.
- Activate becomes available once the count shows. Activating disables the matching links in the background.
- The job scans every link twice, `blocklistCacheSeconds` apart (default 60). The second scan catches links saved against the cached list.
- With the defaults, visitors get the link-removed page (410) about two minutes after activation, longer on a large table.
- Removing an entry does not re-enable links. The entry moves to Removed.
- In Removed, the "Re-enable N links" button stays available when the entry disabled any.
- A link that another active entry also matches stays blocked under that entry.

The permissions of the jobs Lambda are listed in [operations](operations.md).

## Nightly re-check

The Lambda `shortlinks-<slug>-recheck` runs every day at 02:45 in `timeZone`.

| Setting | Default | Meaning |
|---|---|---|
| `recheckLookbackDays` | 7 | Only links clicked within this many days are considered |
| `recheckIntervalDays` | 7 | Links checked more recently than this are skipped |
| `recheckMaxLinksPerNight` | 500 | Links re-followed in one night |
| `recheckBatchSize` | 50 | Links handed to the parallel checks at a time |
| `recheckConcurrency` | 2 | Links checked in parallel |

- A link that now fails a check is disabled with a notice, and the admin is notified.
- A Web Risk outage stops the run without disabling anything.
- A destination that cannot be reached keeps its stored chain.
- The run stops when it uses its share of `recheckChecksPerDay`. The next night continues.

### Check every active link once

Run this before inviting anyone, or after changing the blocklist or the key.

```sh
aws lambda invoke --profile <profile> --region <region> --function-name shortlinks-<slug>-recheck --invocation-type Event --cli-binary-format raw-in-base64-out --payload '{"mode":"all"}' /dev/null
aws logs tail /aws/lambda/shortlinks-<slug>-recheck --profile <profile> --region <region> --since 30m
```

- Repeat the invoke until the `Re-check finished` log line shows `done: true`.
- A run that checked links reports `done: false`. Repeat until a run finds nothing left and reports `true`.
- If a run stopped at the daily share, repeat on the next day.

## Web Risk key

The key lives in the Secrets Manager secret `shortlinks-<slug>/web-risk` as `{"apiKey":"…"}`.

- Creating the Google Cloud key and its quotas is covered in [Google Cloud](deploy/06-google-cloud.md).
- Creating the secret is covered in [secrets](deploy/10-secrets.md).
- The deploy does not need the secret. Without it every check that reaches Web Risk answers 503.

### Rotate the key

1. Create the new key in the Google Cloud console, restricted to the Web Risk API.
2. Write the new key to a file with an editor, never on the command line.
3. Store it, then remove the file.

```sh
umask 077
# edit <file> so it contains {"apiKey":"…"}
aws secretsmanager put-secret-value --profile <profile> --region <region> --secret-id shortlinks-<slug>/web-risk --secret-string file://<file>
rm <file>
```

- Running functions read the secret once per cold start, so they pick up the new key as they restart.
- After a day of normal checks, delete the old key in Google Cloud.
