# Shortlane release verification

27 December 2026 | Windows | Node 24.14.1 | npm 11.11.0 | local MongoDB | headless Chrome

**Suitable for source review and a locally configured assessment. Production sign-off remains open.** No live mailbox, production records or external submissions were used. The UI and package retain the Hirevia AI name.

## Reproduction and evidence

A temporary Git repository contained only the source allowlist. An independent local clone ran npm ci (413 packages added), npm run build (8.93 seconds) and npm test (130 passed, 0 failed, 0 skipped in 100.58 seconds). The development start command from package.json ran with a copy of .env.example, random JWT secret, isolated MongoDB database and test port. It initialized 40 collections. GET / returned 200, the private summary returned 401 with no-store, and /.env and a private upload probe returned 404. The disposable database was removed. HTTPS and production SMTP were outside this startup test.

| Area | Evidence and boundaries |
| --- | --- |
| Authentication and authorization | MongoDB integration tests covered verification, recovery, refresh rotation, logout, rate limits, account isolation, campus role restrictions and cross-college access. Mail delivery and Google callbacks used fixtures. |
| Applications and interviews | CRUD, versions, history, owner filtering, round edits, overlap, attendance, cancellation, rescheduling, local midnight and mixed completed/upcoming counts passed. The benchmark asserted 1,125 upcoming rounds among 1,500. |
| Offers, deadlines and dashboard | Tests covered pending and accepted decisions, private links, dashboard totals and combined registration, follow-up, interview and offer dates. Calendar retries and disconnect used a simulated provider. |
| Notifications and campus | Integration tests covered demo actions, linked applications, duplicate events and submissions, isolation, eligibility, expiry, withdrawal, reconnect and reminder delivery logic. No external application was submitted. |
| Browser workflows | npm run perf:smoke passed on the dashboard and 21 routes at 390, 768 and 1366 pixels. It checked document overflow, page errors, HTTP failures, pagination, dashboard lists, calendar events and editor loading. npm run test:campus passed 2/2 including the API scenario also in npm test. Chrome exercised two tabs, bookmarks, registration, messages, reload, sign-in, filters and reset including widths 375, 768 and 1280. |
| AI and coding | Adapter tests verified failure handling, output validation, Judge0 request limits, polling, verdict mapping and server comparison of test output. npm run test:ai:live and npm run test:code:live both skipped. No live inference or remote code execution was verified. |
| Gmail | Simulated tests covered read-only scope, callback validation, ambiguous matches, duplicate imports, review, revoked consent and isolation. Local provider initialization failed because the configured callback path and port differ from the direct Express endpoint. The private configuration was left intact. |
| Security and error handling | Session, unauthorized access, private document, validation, provider failure, duplicate request and stale state tests passed. The PWA regression test confirms activation preserves unrelated caches. This is a scoped QA review, with no penetration test or production duplicate scan. |

## Measured local performance

npm run analyze measured 372,950 initial JavaScript bytes, 116,420 gzip and 100,681 Brotli across the entry and static imports. The analytics chunk is still 437.64 kB raw on demand. npm run perf used 1,500 applications, 1,500 interviews and 1,500 notifications in isolated collections.

| Measurement | Median |
| --- | ---: |
| Five cold Chrome sessions, service workers blocked | 12 requests |
| First contentful paint | 160 ms |
| First application row | 402.5 ms |
| Summary | 36.37 ms |
| Ten applications | 7.92 ms |
| Thirty notifications | 10.26 ms |
| Twenty-five interviews | 13.34 ms |
| MongoDB application page read | 1.15 ms |

HTTP timings include body decoding and JSON parsing over loopback, with 11 measured requests per endpoint after warmup. Explain examined 10, 30 and 25 documents for the corresponding indexed page, notification cursor and scheduled round queries. No repeated request path appeared in the sampled initial trace. Visible sessions still check notifications every minute. These measurements do not predict production concurrency or mobile-network latency. Lighthouse was not run.

## Changes in this audit

- package.json and package-lock.json upgrade MongoDB to 7.10.1 and compression to 1.8.2. ExcelJS overrides pin unzipper 0.12.5 and uuid 11.1.1. The online npm audit went from five flagged packages (one critical, three high, one moderate) to zero. Installation still prints transitive deprecation warnings. Keep testing spreadsheet exports and validate the driver against the deployment cluster before rollout. No data migration or schema change.
- public/sw.js and test/pwa.test.js restrict obsolete cache cleanup to this app. scripts/perf.mjs adds responsive checks. test/campus.browser.js uses the installed playwright-core and matches the API fixture's three remaining deadlines after registration. The old assertion expected only one.
- .gitignore protects environment variants, key files, uploads and output. README.md, docs/campus-demo.md and this report correct setup and deadline guidance. The release archive contains source and fictional fixtures only. The allowlist excludes local secrets, dependency trees, logs, builds, private uploads and Git history. A scan compared files with configured credential values and common key patterns. .env.example contains blank credential fields and public defaults.

## Before deployment

Follow Run locally in README.md. Supply a unique JWT secret, MongoDB URI, SMTP capture for local OTP or authenticated production SMTP and a verified sender. Run the reminder worker. Use HTTPS, secure cookies and a reverse proxy to the loopback server. Configure stable encryption keys for enabled integrations. For Gmail set the callback in both Google and the server to the exact app origin plus /api/auth/gmail/callback, restart, consent and test review with a dedicated mailbox. Configure Google sign-in, Calendar and VAPID separately as needed. Configure Gemini and an isolated Judge0 service and rerun both live checks. Validate real delivery, backups, multi-user load and target devices before production.

Campus simulation, development inbox samples, fallback job listings and explicitly selected demo AI are fictional. The smoke suite does not exercise every button, browser engine, accessibility flow or provider. The sanitized snapshot was cloned locally. No GitHub remote, history, CI or deployment was verified or published.
