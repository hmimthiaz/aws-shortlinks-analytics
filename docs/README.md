# Documentation

Every page in this repository's documentation, with one line on what it covers.

## Deploy guide

Start at the [deploy guide](deploy/README.md) to go from an empty AWS account to a live site.

**Part A: Before you start**

- [Prerequisites](deploy/01-prerequisites.md): what you need before the first step.
- [Costs](deploy/02-costs.md): what a deployment costs and what caps it.
- [AWS SSO](deploy/03-aws-sso.md): set up the AWS CLI profile.
- [Domain](deploy/04-domain.md): get a Route 53 hosted zone ready.
- [Slow requests](deploy/05-slow-requests.md): what to do when AWS holds a request for review.
- [Google Cloud](deploy/06-google-cloud.md): create the Google sign-in credentials.

**Part B: Configuration files**

- [deploy.json](deploy/07-deploy-json.md): fill in the deployment settings.
- [site.json](deploy/08-site-json.md): add your site content.
- [Blocked codes](deploy/08b-blocked-codes.md): the words members cannot use in a custom code.

**Part C: Deploy**

- [Install](deploy/09-install.md): install the project's dependencies.
- [Secrets](deploy/10-secrets.md): store the secrets the deployment reads.
- [Bootstrap](deploy/11-bootstrap.md): prepare the account and region for CDK.
- [First deploy](deploy/12-first-deploy.md): deploy the stacks.
- [Admin sign-in](deploy/13-admin-sign-in.md): sign in as the admin for the first time.
- [CloudFront plans](deploy/14-cloudfront-plans.md): move the distributions to the flat-rate plan.
- [Alarm emails](deploy/15-alarm-emails.md): confirm the alarm subscriptions.
- [Email](deploy/16-email.md): turn on email through Amazon SES.
- [Reserved concurrency](deploy/17-reserved-concurrency.md): cap the redirect Lambda.
- [Contact form](deploy/18-contact-form.md): set up reCAPTCHA Enterprise.
- [Go live](deploy/19-go-live.md): final checks before you share the site.
- [Turn invites on](deploy/20-invites-on.md): let members invite others.

**Part D: Tear down**

- [Remove everything](deploy/remove.md): delete the stacks and the data they keep.

## Reference

- [Configuration](configuration.md): every setting in `config/deploy.json`.
- [Site content](site-content.md): every key and block type in `config/site.json`.
- [Website](website.md): how the public pages are built and served.
- [App](app.md): sign-in, sessions and what the app shows.
- [Members](members.md): join requests, invites, blocking and cleanup.
- [MCP connector](mcp.md): let members manage links from AI apps.
- [Link safety](link-safety.md): how destinations are checked.
- [Click analytics](click-analytics.md): raw logs, daily totals and recounts.
- [Email](email.md): what the app sends and how to control it.
- [Operations](operations.md): alarms, abuse, secrets and concurrency.
- [Privacy](privacy.md): what is stored about visitors and members.

## Project

- [Changelog](../CHANGELOG.md): what changed in each release.
- [Contributing](../CONTRIBUTING.md): how to report issues and send pull requests.
- [Security](../SECURITY.md): how to report a vulnerability.
