# aws-shortlinks-analytics

<p align="center">
  <a href="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/gitleaks.yml"><img alt="Gitleaks" src="https://github.com/hmimthiaz/aws-shortlinks-analytics/actions/workflows/gitleaks.yml/badge.svg?branch=main"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/hmimthiaz/aws-shortlinks-analytics"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/hmimthiaz/aws-shortlinks-analytics/badge"></a>
  <a href="https://www.bestpractices.dev/projects/17436"><img alt="OpenSSF Best Practices" src="https://www.bestpractices.dev/projects/17436/badge"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://claude.com/claude-code"><img alt="Built with Claude Code" src="https://img.shields.io/badge/Built%20with-Claude%20Code-D97757?logo=claude&logoColor=white"></a>
</p>

An invite-only URL shortener with click analytics, deployed to your own AWS account with your own
domain. [dxb.io](https://dxb.io) runs on it.

**[Deploy your own](docs/deploy/README.md)**, from an empty AWS account to a live site.

## Features

- Short links on your domain with cached 302 redirects.
- A members' app at `app.<domain>`: sign in with Google, create, edit, disable and delete links.
- Members may choose their own link code; a configurable blocked list keeps offensive and look-alike brand names out.
- A QR code for every link, with PNG and SVG downloads.
- Members join by invite or by a request the admin approves; the admin can block people.
- Daily click stats per link: clicks, bots, countries, referrers and devices.
- Click logs in S3 as Parquet, queryable with Athena.
- Every new or changed destination is checked with Google Web Risk; links clicked in the past week are re-checked weekly.
- Email through Amazon SES: invites, a daily digest and admin alerts.
- A public website, with an optional contact form protected by reCAPTCHA Enterprise.
- An optional MCP connector: AI apps such as Claude and ChatGPT manage a member's own links over MCP with OAuth sign-in. Off by default; see [MCP](docs/mcp.md) and [step 21](docs/deploy/21-mcp.md).
- A WAF rate limit, a monthly budget alert and email alarms.

## Stack

TypeScript, AWS CDK. CloudFront, Lambda, DynamoDB, Cognito (Google sign-in), Kinesis Data
Firehose, S3, Step Functions, Athena, Amazon SES. Google Web Risk for link checks.

## Privacy

- No visitor IP addresses are stored.
- Only the referrer's domain is kept, never the full URL.

Details are in [docs/privacy.md](docs/privacy.md).

## Cost

With both distributions on CloudFront flat-rate plans, CloudFront and WAF cost a fixed monthly fee; Lambda and DynamoDB bill per request. See [costs](docs/deploy/02-costs.md).

## Documentation

- [Deploy guide](docs/deploy/README.md): step by step, from an empty account to a live site.
- [Documentation index](docs/README.md): every page, with one line each.
- [Configuration](docs/configuration.md): every setting in `config/deploy.json`.
- [Operations](docs/operations.md): alarms, abuse, secrets and concurrency.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE). Third-party licenses are in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

The example blocked codes list (`config/blocked-codes.example.json`) uses the List of Dirty, Naughty, Obscene, and Otherwise Bad Words (https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words), CC BY 4.0. Spaces and punctuation removed; entries found inside common words made exact.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).
