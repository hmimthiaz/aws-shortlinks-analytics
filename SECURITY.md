# Security policy

## Reporting a vulnerability

Please report security problems privately: open the repository's **Security** tab and choose
**Report a vulnerability**. Do not open a public issue, pull request or discussion for a security
problem.

Include what you found, how to reproduce it and what an attacker could do with it. You will get an
acknowledgement within a few days. This is a one-person project, so a fix can take longer; you will
be kept informed and credited in the advisory unless you ask not to be.

## Supported versions

Only the latest commit on `main` is supported. Fixes are not backported.

## Scope

In scope: the code in this repository, including the redirect and app Lambdas, the link checker
and its fetcher, the admin and member app, the background jobs, and the AWS CDK infrastructure it
creates.

Out of scope:

- Weaknesses in AWS, Google, or other third-party services themselves.
- A deployment's own configuration or operation by someone other than this project, including any
  site that runs this code.
- Denial of service by volume, and findings that need a compromised AWS account or admin Google
  account.
- Reports from automated scanners without a demonstrated impact.
