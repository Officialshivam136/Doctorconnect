# Security review (2026-12-02)

A pre-deployment review of the API, the web app and the deployment configuration, done as an attacker would approach it and fixed as an owner would. Every finding below was **demonstrated first** (a failing test, or a measurement against the deployed demo) and then fixed with a test that keeps it fixed. Findings are ranked by what an attacker could do, not by how hard they were to fix.

**Bottom line.** One high-severity flaw (account pre-hijacking), two medium (SMS/email pumping, a critical-rated supply-chain advisory that was not reachable here), and several low-severity hardening gaps. All are fixed. Authorization, injection, session handling and error handling were examined and held up; the sweeps that proved it now run on every build. What this review **cannot** certify is listed at the end.

## What was examined

| Area | How |
|---|---|
| Every endpoint (128 routes: 108 protected, 20 public) | A generated sweep (`test/security-sweep.test.ts`): signed-out callers get 401 on every protected route; each role that lacks a route's permission gets 403; the list of public routes is pinned, so a new public route must be added on purpose |
| Garbage input | The same sweep sends hostile bodies (prototype pollution, operator objects, SQL text, 200 KB strings, negative and huge numbers) to every route as anonymous, patient, doctor and admin: no 5xx, no leaked internals (stack, SQL, paths, secrets) |
| Object-level access (IDOR) | `test/security-idor.test.ts`: two patients, two doctors, two organizations. Cross-account reads and writes of appointments, payments, video, reviews, visit summaries, support requests, family members, schedules, organizations, members, invitations, branches: all refused (403/404), nothing changed, nothing leaked |
| Authentication and sessions | Code review plus tests: forged, expired, wrong-key, wrong-issuer, wrong-algorithm and `alg=none` tokens; role claims inside a token are not trusted; rotating refresh tokens with reuse detection; revocation on password reset; account lockout; MFA (TOTP replay protection, hashed single-use recovery codes) |
| Cookies, CORS, headers | Measured on the **deployed** demo: cookies are `HttpOnly; Secure; SameSite=Lax` (the CSRF token is readable by design); a hostile origin gets no `Access-Control-Allow-Origin`; HSTS, `nosniff`, frame denial, CSP present; a faked `X-Forwarded-For` does not reset a rate limit |
| Injection | No `$queryRawUnsafe`, `eval`, shell execution or `innerHTML` anywhere; all raw SQL is parameterized; no server-side request to a user-supplied URL (no SSRF surface) |
| Uploads | Key ownership, real file-type check by bytes, size limits, malware scan, private storage, short-lived signed links |
| Privilege escalation | Mass-assignment tests (a user adding `role`, `status`; a doctor adding `publiclyBookable`, `verificationStatus`); nobody can self-register as an operator |
| Secrets | Scan of all git history and tracked source: no real secrets. `.env` is not tracked |
| Dependencies | `pnpm audit` on production dependencies |
| Deployment configuration | Docker, compose, Render Blueprint, Vercel configuration |

## Findings and fixes

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | **High** | **Account pre-hijacking.** Anyone could register someone else's email address first (with their own password and role). If the real owner later registered and verified that address, the account stayed the attacker's: same password, same role. The attacker then signs in to the owner's account. | Registering an unverified address now replaces the password, name and role with the latest registrant's (the person who will receive the code), revokes sessions, and fixes the patient record to match. Tests: `security-accounts.test.ts` |
| 2 | Medium | **SMS pumping and mail bombing.** Each sign-in route allowed 30 requests a minute per address, including the routes that send an SMS or email to a number or address the caller chooses. With a real SMS provider connected that is a way to run up a bill or harass a stranger. | A separate, stricter limit (10 per 10 minutes per client address, `SEND_LIMIT_PER_10_MIN`) shared by OTP request, registration and password reset, so switching routes buys nothing. A faked `X-Forwarded-For` does not reset it. Tests: `security-limits.test.ts` |
| 3 | Medium (supply chain) | `pnpm audit` reported a **critical** advisory in `cross-spawn` 7.0.6 (command injection when spawning batch files on **Windows**), pulled in by `argon2` (install script) and `@vercel/functions`. Not reachable on the Linux runtime path, but it should not ship. | `overrides: cross-spawn >=7.1.2 <8` in `pnpm-workspace.yaml`; audit is now clean. **Lesson recorded:** the first version of this override had no upper bound, resolved to `cross-spawn` 8.0.0 (ESM only), and crashed the serverless API on its first redeploy. It is capped below 8, and `test/vercel-entry.test.ts` now loads the serverless entry so a broken dependency fails the build, not the deployment |
| 4 | Low | Access tokens were verified without pinning the algorithm (a token signed with HS512 and the right secret was accepted). Not exploitable without the secret, but algorithm choice must not be the token's. | Sign and verify with exactly HS256 (`algorithms` pinned). Tests include `alg=none` and HS512 forgeries |
| 5 | Low | A request body over the size limit produced a **500** (and a false alarm in error monitoring) instead of 413; other library client errors could do the same. | 413 for oversized bodies, 415 for unsupported encodings, and any 4xx raised by a library is passed on as a 4xx, never a 500 |
| 6 | Low | A doctor's document key was checked only with `startsWith("credentials/<their id>/")`, so `credentials/<theirs>/../<another doctor>/file.pdf` passed. S3 treats keys literally so it was harmless there, but another storage backend could resolve it. | Strict check: their prefix, then one file name from the allowed character set, no `..` (`isCredentialKeyOf`) |
| 7 | Low | `docker-compose.yml` published Postgres (weak development password) and Redis on **all network interfaces**. | Bound to `127.0.0.1` |
| 8 | Low | Responses to signed-in requests were not marked uncacheable. | `Cache-Control: no-store` on every API response for a caller who is signed in |
| 9 | Low | The demo's "skip two-step set-up" privilege was granted to any address ending in the demo domain. | Exactly the five published sample accounts, nothing else |
| 10 | Info | The registration route answered faster for an address that already had an account (the password was hashed only for new ones). | The password is hashed first on every path |
| 11 | Info | The sign-in page opened the video link without checking its scheme. | Only `https` links are opened, with `noopener,noreferrer` |
| 12 | Info | The proxy trust setting was hard-coded to 1 hop. Behind a different number of proxies, clients could share, or spoof, a rate-limit identity. | `TRUST_PROXY_HOPS` (documented in `.env.example`) |

## Accepted risks and known limitations (not fixed, on purpose)

- **Content-Security-Policy allows inline scripts** on the web app (Next.js emits small inline scripts). Mitigations: no user HTML is ever rendered (React escapes everything), every other directive is strict, `X-Frame-Options: DENY`. A nonce-based policy is a later hardening.
- **Account lockout can be used to lock someone out** (five wrong passwords lock an account for 15 minutes), and a locked account answers differently, which reveals that it exists. This is the usual trade-off; per-address rate limits bound it. A step-up challenge or CAPTCHA would be the next control.
- **Residual enumeration by timing** on registration and OTP request (the work done differs slightly between an existing and a new address). The response bodies are identical. Removing it fully needs queued, asynchronous sending.
- **No breached-password screening and no CAPTCHA.** Passwords must be 10 to 128 characters and are stored with Argon2id.
- **Rate limits are per server instance unless Redis is configured.** Production requires Redis (the API refuses to start without it); the demo does not use it, so its limits are per instance.
- **The public demo publishes shared accounts on purpose.** It must never hold real information (see `docs/DEPLOYMENT.md`).

## Not covered by this review (be honest about the gap)

- **No live third-party integrations** (Razorpay, MSG91, SES, S3, ClamAV, Daily) were exercised: their configuration and failure handling are tested against fakes only. Webhook signature checking is constant-time and tested, but not against Razorpay's real signatures.
- **The mobile app** was not reviewed (token storage, certificate pinning, deep links).
- **Infrastructure** (account security, network policy, backups, secrets management on the host, monitoring) is the hosting provider's and the operator's job. Turn on two-factor authentication for the GitHub, Render and Vercel accounts.
- **This was a code and configuration review plus automated tests, not a third-party penetration test.** Before real patients use this, commission one, and add legal and privacy review (`LAUNCH_READINESS.md`).
- **Denial of service by traffic volume** was not load-tested.

## Keeping it fixed

`security-sweep`, `security-idor`, `security-accounts`, `security-limits` and `vercel-entry` run with the rest of the API tests. If a route is added without authentication, or a permission check is dropped, or an error starts leaking internals, the build fails.
