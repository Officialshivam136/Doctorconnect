# Security policy

DoctorConnect handles health-related information, so security reports are taken seriously.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private reporting instead: open the repository's **Security** tab and choose **Report a vulnerability**. Include what you found, how to reproduce it, and what an attacker could do with it. Do not include real personal data.

You can expect an acknowledgement, a plain description of what will be done, and credit if you want it once the issue is fixed.

## Scope

In scope: the API (`apps/api`), the web app (`apps/web`) and the mobile app (`apps/mobile`) in this repository, including authentication, authorization (access to another person's appointments, summaries or support requests), payments and refunds, file uploads, and anything that could expose health information.

Out of scope: findings that need a compromised device or account, denial of service by sheer traffic, and problems in third-party services themselves.

## Supported versions

The project is pre-launch and has no released versions. Only the `main` branch is maintained.

## For people running their own copy

- Generate every secret yourself (`openssl rand -base64 48`); never reuse the examples.
- The API refuses to start in production with mock providers or console senders enabled. Do not work around that.
- Keep `DATA_ENC_KEY` safe and backed up. Losing it makes the data it protects unreadable.

The design-level threat model and controls are in [`docs/SECURITY.md`](docs/SECURITY.md).
