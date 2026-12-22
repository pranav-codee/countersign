# Countersign

Countersign is a Forge app for Jira Service Management that stops help-desk impersonation. A password reset, MFA reset, access grant or bank-detail change can't be completed until the real person has confirmed it, and the block is the same for a human agent, an Automation rule and an AI agent. If the real owner says "This wasn't me", the request is stopped for good and security is told.

## Three principles

- **Proof comes only through a channel the company already controls.** No identity documents, selfies or voice samples.
- **The workflow enforces it.** In Enforce mode, Resolve is refused until the proof is in.
- **AI can ask for proof and never grant it.** No action, skill or MCP tool can enter a code, approve, verify or override.

## Try it

1. [Install Countersign](https://developer.atlassian.com/console/install/e82240d4-a608-479f-90a3-601dc676b99a?signature=AYABeBoSYywx70FNO8QeavA%2F8nMAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBmQZeqYOkuO%2FtKc8DFc8%2BVAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIKZOxZh8OVHsF0x7QIBEIA7lDGnWkwN6fjkpcQWKR3fkLaScEkacUXFUCGYVD3vKdSv3yyAzMUZmDdyVHSH%2FTTGbfKWYxY5QGLvZScAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHN4mTsr2XE65xSf5l0CNCVAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMh2ShN1rT2piTInA2AgEQgDuDE4C4j%2FA8XtLrNiIeAtXQLgr33r36LylYozsq1lY%2BwzsPZKJGNgf5fxJeERirDquAozivaCqXwDhEJQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAStEQ%2F815onCW%2BKmiMBChCAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwUFg9b5fgrqtvuLUACARCAO1fDoI8LIwSMr4SnkTDOQjM%2FQj0a4i%2BTUXSAMvqqAlXAig7PWJw%2B5cRjyknc8lBbJ0KCCQ3%2BgjXNl88VAgAAAAAMAAAQAAAAAAAAAAAAAAAAAAl5LzWnOF%2FTpQXrTSsrvzj%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLWVIeVdMwAbzo7PPnaWZ%2BHK7I%2F1KJBF8meUVWVnsaBtFQ5wcO1s2t3g9P4Qnbdc2d9zeB9iydOY8HHq4SyI4d8lGM%3D&product=jira) on a Jira Cloud site with Jira Service Management. You must be an organisation admin of the site.
2. Follow [docs/JUDGES.md](docs/JUDGES.md): setup, demo data and three short journeys, each step with its expected result. It also lists the known limitations.
3. Check an exported ledger without the app, using the verifier at https://github.com/pranav-codee/countersign-public. That repository also holds the privacy policy and the terms of use.

## Run the tests

You need Node 22 or 24.

```
npm install
npm test
npm run test:coverage
```

`npm run lint` and `npm run typecheck` run the other checks. None of these needs an Atlassian account.

## Deploy your own copy

You need the Forge CLI and an Atlassian account. Run `forge register` first, because the app id in `manifest.yml` belongs to this app. Then follow [docs/PRODUCTION.md](docs/PRODUCTION.md), which covers the code key that the app needs. Run `npm run build:ledger-export` before every `forge deploy`: it builds the one Custom UI page, which isn't committed.

## Where things are

| Path | What it holds |
| --- | --- |
| `src/core/` | The rules: risk, proof, gate, codes, ledger. No Forge imports |
| `src/forge/` | Triggers, queues, validators, storage and calls to Atlassian APIs |
| `src/ui/` | UI Kit screens |
| `static/ledger-export/` | The ledger export page (Custom UI) |
| [docs/PLAN.md](docs/PLAN.md) | The product spec |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Decisions and platform findings, newest first |
| [docs/TESTING.md](docs/TESTING.md) | Site test scripts, and which have run |
| [Audit 1](docs/AUDIT-2026-12-08.md), [audit 2](docs/AUDIT-2026-12-08-B.md), [audit C](docs/AUDIT-2026-12-16-C.md) | Three adversarial audits done within the project. Where audit C's findings stand is in DECISIONS.md, "Audit C status" |
| [docs/TIMINGS.md](docs/TIMINGS.md) | Measured gate times |
| [docs/WRITEUP.md](docs/WRITEUP.md) | The project page, with a source for each number |

## Licence

Licence: MIT. See [LICENSE](LICENSE).
