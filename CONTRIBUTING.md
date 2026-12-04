# Contributing

Thanks for helping. This project is a deployable, invite-only URL shortener for AWS; read the
[README](README.md) for what it does; `docs/deploy/` for deploying.

## Reporting bugs and asking for features

- **Bugs and feature requests:** open a [GitHub issue](https://github.com/hmimthiaz/aws-shortlinks-analytics/issues).
  For a bug, include what you did, what you expected and what happened, plus the version (commit or
  release) you run.
- **Security problems:** never in a public issue. Follow [SECURITY.md](SECURITY.md).

Issues and pull requests are in English.

## Proposing a change

1. For anything bigger than a small fix, open an issue first so the approach can be agreed.
2. Fork the repository and create a branch from `main`.
3. Make the change, with tests and docs (see below).
4. Run `pnpm install` and then `pnpm run gate`. It must pass.
5. Open a pull request against `main` that says what changed and why, and links the issue.

`main` is protected: a pull request can merge only when the required checks pass (`gate` for
typecheck, lint, knip, tests with coverage and CDK synth; Gitleaks; CodeQL; `actionlint` and `zizmor` for the GitHub
Actions workflows) and it is up to date with `main`. Pull
requests are merged with a merge commit, never squashed or rebased, so history stays intact.

## What a change needs

- **Tests.** New behaviour and every bug fix come with automated tests in `test/` (Vitest). A bug
  fix adds a test that fails without the fix. `pnpm test` runs the suite.
- **No dead code, coverage kept.** The gate also runs knip (no unused files, exports or
  dependencies) and fails if test coverage drops below the floor set in `vitest.config.ts`.
- **Code standards.** TypeScript in strict mode, ESLint with type-checked rules and Prettier
  formatting, all enforced by `pnpm run gate`. Fix warnings; do not disable rules to silence them.
- **No deployment-specific values in code.** Domain, region, emails and limits come from config
  (`config/schema.ts`, example in `config/deploy.example.json`). No secrets, account IDs, email
  addresses or personal data in the repository, tests included: use `example.com`, `.test` and
  obviously synthetic IDs.
- **Privacy.** Never log or store visitor IP addresses, member email addresses or Google account
  IDs. If a change alters what is stored or for how long, update `site/privacy.html` in the same
  pull request.
- **Docs and changelog.** When behaviour, configuration or deployment steps change, update the page in [docs/](docs/README.md) and add a line under Unreleased in [CHANGELOG.md](CHANGELOG.md). A new setting also goes in `config/deploy.example.json` (or `config/site.example.json`) and `docs/configuration.md` (or `docs/site-content.md`); tests check this.
- **Infrastructure checks.** Infrastructure changes must pass cdk-nag (AwsSolutions), which runs
  on every synth; any exception is acknowledged next to its resource with a written reason.
- **Deployed identity.** Renames must not change deployed resources; `test/stack-identity.test.ts`
  guards this. See [AGENTS.md](AGENTS.md) for the full list of project rules.

Pull requests never deploy anything: CI has no AWS access. Deployers run `pnpm run diff` and
`pnpm run deploy` in their own accounts.

## License

By contributing, you agree that your contribution is licensed under the project's
[MIT License](LICENSE).
