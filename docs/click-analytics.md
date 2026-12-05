# Click analytics

How a click becomes a raw log record, how the daily totals are counted, and how to recount a day.

## Click logs

- CloudFront writes an access log record for each request to the redirect domain.
- Records go to the log group `/aws/vendedlogs/shortlinks-<slug>/redirect-access`, kept 1 day.
- The stack `shortlinks-<slug>-logs` in `us-east-1` sends them to the Firehose stream `shortlinks-<slug>-access-logs`, in your `region`.
- Firehose buffers up to 15 minutes or 128 MiB, then writes Parquet files to a private S3 bucket.
- The bucket expires objects after 396 days (about 13 months) and is kept if the stack is deleted.
- The Glue database `shortlinks_<slug with underscores>` holds the table `redirect_access`.
- With `appPricingPlan` `pro` or `payAsYouGo`, the app distribution logs to its own group, `/aws/vendedlogs/shortlinks-<slug>/app-access`.
- With `mcpPricingPlan` `pro` and `mcpDistributionId` set, the `mcp.<domain>` distribution logs to `/aws/vendedlogs/shortlinks-<slug>/mcp-access`, kept 30 days, without IP addresses.
- App and MCP access logs never reach this pipeline or the click stats.

### Columns

All columns are strings. The table is partitioned by `dt`.

| Column | CloudFront field |
| --- | --- |
| `ts_ms` | `timestamp(ms)` |
| `request_id` | `x-edge-request-id` |
| `method` | `cs-method` |
| `uri_stem` | `cs-uri-stem` |
| `status` | `sc-status` |
| `country` | `c-country` |
| `user_agent` | `cs(User-Agent)` |
| `referrer_host` | `viewer-request-log-data` |
| `edge_result_type` | `x-edge-result-type` |
| `behavior` | `cache-behavior-path-pattern` |
| `dt` | partition, `YYYY-MM-DD-HH` in UTC |

- `referrer_host` holds only the host of the referrer. A function on the redirect distribution writes it.
- A referrer that is an IP address is logged as `-`.
- Never logged: `c-ip`, `x-forwarded-for`, `c-port`, `cs-uri-query`, `cs(Cookie)`, `cs(Referer)`, `asn`.

### Timing

- Firehose holds records for up to 15 minutes, so logs appear some minutes after the click.
- CloudFront delivers logs on a best-effort basis and can be later.
- Files sit under `access/dt=YYYY-MM-DD-HH/`, by the UTC hour the record arrived.
- A click can land in an earlier or later folder. Filter on `ts_ms`, not only on `dt`.

### Query the logs

Run this in Athena in your `region`:

```sql
SELECT dt, uri_stem, status, country, referrer_host
FROM "shortlinks_example_com"."redirect_access"
WHERE dt >= '2026-12-02-00'
ORDER BY ts_ms DESC
LIMIT 20;
```

- Choose the workgroup `shortlinks-<slug>-stats` in the Athena console, or set a result location on the primary workgroup.
- The workgroup stops any query that scans more than 1 GiB.

## Click stats

- The state machine `shortlinks-<slug>-stats` counts clicks from the raw logs with Athena.
- It writes one totals item per link per day to its own DynamoDB table `shortlinks-<slug>-stats`, separate from the link table.
- EventBridge Scheduler starts it in your `timeZone` (see [configuration](configuration.md)).

| Time | Run | Counts |
| --- | --- | --- |
| 02:15 | full | Yesterday and the day before. Late log records are picked up here. |
| 08:15, 14:15, 20:15 | short | Today so far. |

- On a daylight saving spring-forward day, a run time that does not exist (02:15 in US and central-European zones) is skipped, with no alarm.
- The next day's full run still recounts the day before.
- The day two days back keeps its first count. Recount it by hand if you need late records in it.

### What counts

- Only requests that got a `302` count.
- A `GET` from a browser is a click.
- A `HEAD` request, or a user agent that looks like a bot, link preview or HTTP library, is counted as `bots`.
- That pattern covers search engines, Slack, WhatsApp, Facebook, Pinterest, curl, wget, python, Go and Java clients, and headless browsers.
- An empty user agent is also a bot.
- Each request counts once, by CloudFront request id, on the day of its timestamp in your time zone.
- Countries, referrers and devices break down clicks only, not bots.
- Devices are `mobile`, `tablet`, `desktop` and `other`.

### Totals item

| Attribute | Value |
| --- | --- |
| `pk` | `LINK#<code>` |
| `sk` | `DAY#<YYYY-MM-DD>` |
| `clicks`, `bots` | Counts for the day |
| `countries`, `referrers`, `devices` | Maps of the top 20 keys; the rest are added into `other` |

- A request with no referrer is counted under `-`.
- Every run recounts its days from the raw logs and overwrites their items.
- A failed short run is fixed by the next run. A failed 02:15 run needs the manual recount below.
- Records that arrive more than about 6 hours after a day ends are not counted.
- Totals are written only for links that exist and are neither removed nor deleted.
- Each day with clicks also moves the link's `lastClickedOn` forward to that day.
- Each link item keeps `clicks`, its lifetime human clicks.
- The writer adds the difference between a day's new and previous count in the same transaction, so recounts never double count.
- The stats page in the app shows the last update time and explains how numbers are counted.

### Recount a day

- Dates up to today are accepted. Logs are kept 13 months.
- Start a recount only when no other stats run is in progress.
- An older run that finishes later can overwrite newer totals.
- Check with `aws stepfunctions list-executions --profile <profile> --region <region> --status-filter RUNNING --state-machine-arn <arn>`.
- After a failed-run email from the 02:15 run, recount both of its days (yesterday and the day before).

```sh
aws stepfunctions start-execution --profile <profile> --region <region> \
  --state-machine-arn arn:aws:states:<region>:<account>:stateMachine:shortlinks-<slug>-stats \
  --input '{"mode":"full","date":"2026-12-01"}'
```

- Athena query results are deleted after 7 days.
- A failed run, or a day with no successful run, emails `alertEmail`. See [operations](operations.md) for alarms.

## UTM tags

- With `passUtmTags` (top level in `deploy.json`, default `true`), UTM tags on a short link are added to the destination.
- Example: `https://<domain>/<code>?utm_source=newsletter` lands on the destination with `utm_source=newsletter`.
- Only `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and `utm_content` pass.
- Each value is at most 100 characters of letters, digits, spaces and `. _ ~ : -`. Anything else is dropped.
- A tag the destination already sets keeps the destination's value.
- Destinations signed with `X-Amz-Signature`, `X-Goog-Signature`, `Signature` or `sig` get nothing added.
- A CloudFront Function adds the tags after the cache lookup, so cached redirects never carry one visitor's tags to another.
- The query string is never logged or counted.
- Link checks follow the stored destination without visitor tags. See [link safety](link-safety.md).
- The tags cannot change the destination's host.
- A destination that redirects differently for a UTM value is not checked for each value.
- `false` removes the function.

See also [privacy](privacy.md).
