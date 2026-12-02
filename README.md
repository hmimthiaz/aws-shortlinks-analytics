# aws-shortlinks-analytics

An invite-only URL shortener with click analytics, deployed to your own AWS account with your own
domain. [dxb.io](https://dxb.io) runs on it.

> **Work in progress.** Not deployable yet. Deploy steps, prerequisites and costs will be added
> when the first version is built.

## What it does

- Short links on your domain (`your.domain/<code>`) with fast, cached redirects.
- Sign in with Google; only users you approve can create links.
- Per-link click stats: clicks, countries, referrer domains and devices. Bots and link previews are
  counted separately.
- Links checked against Google Safe Browsing when created and re-checked while in use.
- Built to keep the AWS bill predictable during traffic spikes.

## Stack

TypeScript, AWS CDK. CloudFront, Lambda, DynamoDB, Cognito (Google sign-in), Kinesis Data
Firehose, S3, Step Functions, Athena. Google Safe Browsing for link checks.

## Privacy

No IP addresses are stored. Only the referrer's domain is kept, never the full URL.

## License

[MIT](LICENSE)
