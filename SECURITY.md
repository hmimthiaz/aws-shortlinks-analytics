# Security policy

## Reporting a vulnerability

Please report security problems privately: open the repository's **Security** tab and choose
**Report a vulnerability**. Do not open a public issue, pull request or discussion for a security
problem.

Include what you found, how to reproduce it and what an attacker could do with it. You will be kept
informed and credited in the advisory unless you ask not to be.

## Disclosure timeline

This project follows coordinated disclosure:

- **Within 3 days:** acknowledgement of the report.
- **Within 10 days:** an assessment of whether it is a vulnerability, and its severity.
- **Within 90 days of the report:** a fix released on `main` and a published GitHub security
  advisory crediting the reporter. Critical issues are fixed as fast as possible.

If a fix needs longer, the reporter is told why and given a new date. Please keep the details
private until the advisory is published or 90 days have passed, whichever comes first.

Private reports go to
[https://github.com/hmimthiaz/aws-shortlinks-analytics/security/advisories/new](https://github.com/hmimthiaz/aws-shortlinks-analytics/security/advisories/new).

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
