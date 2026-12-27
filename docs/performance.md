# Shortlane performance audit

## Measured results

These are local development-machine measurements of the production assets and authenticated API. Times are medians. Sizes use bytes. The starting point was a new build of the supplied checkout. It was larger than the earlier 617 KB estimate.

| Metric | Before | After |
| --- | ---: | ---: |
| Initial JS across all static imports | 841,988 | 372,950 |
| Initial JS gzip | 236,659 | 116,420 |
| Initial JS Brotli | 194,378 | 100,681 |
| Initial JS files | 1 | 3 |
| Initial HTTP requests | 14 | 12 |
| First contentful paint | 156 ms | 120 ms |
| First application row visible | 913.4 ms | 239.2 ms |
| Dashboard API | 54.68 ms | 36.65 ms |
| Dashboard decoded JSON | 1,153,412 | 1,669 |
| Applications page 1, limit 10 | 11.11 ms | 7.01 ms |
| Notifications, limit 30 | 9.23 ms | 9.16 ms |
| Interview list | 43.51 ms for all | 11.28 ms for 25 |
| Interview list decoded JSON | 428,324 | 7,173 |
| Application read via MongoDB driver | 17.44 ms for all | 0.95 ms for 10 |
| Application read explain executionTimeMillis | 7 ms | 1 ms |
| Application documents examined | 1,500 | 10 |
| Lighthouse score | Unmeasured | Unmeasured |

The 108,563-byte entry imports a 222,268-byte React runtime and 42,119-byte realtime chunk. The total includes all three. Initial JS fell 55.7% raw and 50.8% gzip. Rollup's module rendered lengths identify contributors before final minification. The analyzer calculates gzip and Brotli independently for each emitted JS file using Node defaults. Negotiated wire sizes depend on server compression settings and cache state.

## Method

- scripts/analyze.mjs invokes Vite, follows static imports from the entry, and lists deferred chunks separately. Baseline and optimized builds used the same size method.
- scripts/perf.mjs starts a temporary Express server with a test mailbox and unique MongoDB collection prefix. It creates a verified account, 1,500 applications, 1,500 interview rounds and 1,500 notifications. It checks that the dashboard preserves 1,125 upcoming interviews. Cleanup drops only this run's temporary collections.
- Each API sample includes local HTTP, decompression if enabled and JSON decoding. One warm-up is discarded before eleven measured requests per route. The notification difference is small enough to treat as noise. The dashboard, interviews and database read comparisons reflect delivering less data. The application list query used the same page and limit on both builds.
- Chrome used five clean, authenticated browser contexts with service workers blocked. The first-row metric samples performance.now when Playwright observes a visible application action row. Request totals count browser request events through 1.2 seconds after that point. FCP comes from the browser Paint Timing API. No CPU throttling, WAN emulation, live AI calls or external OAuth accounts were used. These results do not estimate concurrent production capacity.
- The browser smoke check opens application pagination, interview and deadline cards, 21 student feature routes and the CodeMirror editor. It checks HTTP and browser errors. It does not complete external flows or exercise every form.
- Run npm run analyze, npm run perf, npm run perf:smoke and npm test. The --baseline switch was used only on the earlier code and assets. Rerunning it on the new build will not recreate the old application.

## Changes and query plans

The server's development NODE_ENV previously affected the React bundle. Vite now isolates its environment. Route imports defer campus, Gmail, document tools, interview preparation and other feature screens. Suspense and an error boundary wrap navigation. Calendar, analytics and board remain deferred. CodeMirror loads on demand with a separate grammar for each language. Recharts, MongoDB, PDF generation, Excel and provider SDKs are absent from the startup graph. React, React DOM and FullCalendar core each resolve to one installed version. FullCalendar core is a required peer. Unused named icon imports were removed.

GET /api/applications/summary returns ten projected recent rows, counters and zone metadata. Sections 1, 2 and 3 return interviews, offers and due items in pages of 25. The server groups round counts by application and local date boundaries. The legacy dashboard endpoint remains available. The list requests compact rows and fetches a full application only on edit or timeline open. Search sorts before projection and paging. The board retains its existing batched full-record contract for drag-and-drop edits.

For supported list routes, page starts at 1, limit is capped at 100, q uses escaped literal matching and order accepts asc or desc. Sort and status fields are controller-specific. Campus context, officer drives, interviews, offers, coding submissions, resume analyses, mock interviews, career feedback and cover letters expose pagination with page, limit, pages, total and hasMore. Applications keep existing top-level metadata. The calendar requests overlapping date ranges. Notifications use beforeSeq or afterSeq with hasMore and nextSeq. Inbox search uses server-side filters instead of downloading all older pages. Compact coding history loads source on demand.

Verified executionStats on the final dataset:

| Query | Winning index | Keys / documents examined |
| --- | --- | ---: |
| Recent applications | ownerId_1_updatedAt_-1__id_-1 | 10 / 10 |
| Notification cursor | ownerId_1_seq_-1 | 30 / 30 |
| Next scheduled rounds | ownerId_1_status_1_start_1 | 25 / 25 |

Additional compound indexes cover campus institution/status/deadline, owner/application offers and student/tracker registration reads. The code uses the native MongoDB driver and projections. There is no Mongoose hydration step. The server bounds connection checkout at five seconds, has a 40-connection maximum per server and retires idle connections after one minute. Request-body and header timeouts are 120 and 30 seconds. Selected paged queries have a ten-second MongoDB execution limit. The client times out ordinary GETs after 30 seconds. Authentication checks remain per request. Session activity timestamps coalesce writes within 30 seconds.

Only in-flight GETs share results within the current signed-in account. Mutations invalidate pending reads. Aborted requests, per-owner realtime updates, cursor paging, server-side deadline batching and the existing search cache reduce repeated work. API responses default to private no-store. Static fingerprinted assets have immutable caching and negotiated compression.

## Remaining costs

Summary assembly still processes projected owner data and grouped rounds. Detailed sections sort projected data on the server before slicing. The compatibility dashboard, Kanban board, application choice lists, offer ranking across pages and very dense calendar ranges can still scale with the full matching set. Deep offsets and unanchored text search cost more at high cardinality. Measure those paths on representative production hardware before introducing materialized counters or a separate search service. The largest deferred chunks are analytics (437,638 bytes), the editor core (409,773 bytes) and calendar (318,208 bytes). Lighthouse and multi-user saturation were not benchmarked.

## Files

- Build and verification: package.json, package-lock.json, vite.config.js, scripts/analyze.mjs, scripts/perf.mjs, test/api.test.js, README.md, docs/performance.md and rebuilt dist assets.
- Backend in server/: app.js, auth.js, google.js, index.js, summary.js, pagination.js, search.js, tracking.js, campus.js, interviews.js, offers.js, notifications.js, inbox.js, coding.js, careerFeedback.js, coverLetters.js, mockInterviews.js and resumeAnalyzer.js.
- Client in src/: account.jsx, main.jsx, dashboard.js, search.jsx, page-controls.jsx, use-notifications.js, inbox.jsx, notifications.jsx, campus-demo.jsx, campus-student.jsx, campus-officer.jsx, coding.jsx, code-editor.jsx, interviews.jsx, offers.jsx, career-feedback.jsx, cover-letters.jsx, mock-interviews.jsx, resume-analyzer.jsx and style.css.
- Additional named import cleanup in src/: analytics.jsx, campus-admin.jsx, companies.jsx, documents.jsx, email-updates.jsx, extension-settings.jsx, goals.jsx, jobs.jsx, prep.jsx, recommendations.jsx, reminders.jsx and skill-gap.jsx.
