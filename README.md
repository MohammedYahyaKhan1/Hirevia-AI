# Hirevia AI

Hirevia AI is a MERN stack application that helps students manage job applications and campus placements in one place. Students can check their eligibility for a drive, register, prepare for interviews and compare offers. Placement officers can manage drives, shortlist candidates, schedule rounds and publish results.

A campus registration links to the student’s private application tracker. The dashboard brings together interview dates, registration deadlines and pending offer decisions so students can see what needs attention next.

#DEMO LOGIN
User:mohammedyahyakhan43@gmail.com
Password:Yahya@786

## Features

- **Application tracker** — Search and filter applications, switch between list and Kanban views, review stage history and flag possible duplicates.
- **Campus placements** — Check eligibility against academic criteria, register for drives and follow announcements. Students, placement officers and administrators have separate views and permissions.
- **Interviews and offers** — Schedule multiple rounds per application, track rescheduled interviews and compare compensation and response deadlines.
- **Preparation** — Practice questions across 10 topics, take timed tests with server-side scoring and solve coding problems in Python, JavaScript, Java or C++.
- **Career tools** — Manage résumé versions, compare skills with job descriptions and build a learning plan. Optional Gemini features provide résumé feedback, mock interviews and cover-letter drafts.
- **Notifications and reporting** — Receive real-time updates, chat with placement officers, review suggested Gmail updates and export application records to PDF or Excel.

## Technologies and architecture

| Layer | Technologies | Responsibility |
| --- | --- | --- |
| Web interface | React, Vite, JavaScript, CSS, FullCalendar, Recharts | Dashboard, forms, calendars and charts |
| API | Node.js, Express, JWT, bcryptjs | Authentication, permissions, validation and placement workflows |
| Data | MongoDB with the official Node.js driver | Applications, interview rounds, offers, campus records and notifications |
| Messaging | Socket.IO, Nodemailer, Web Push | Live updates, verification emails and reminders |
| Optional services | Gemini, Judge0, Gmail and Google Calendar | AI feedback, isolated code execution, email review and calendar sync |
| Testing | Node.js test runner, Playwright | Unit, API and browser tests |

Vite builds the React interface into `dist/`. Express serves the interface and the `/api` routes from the same origin. The server checks the signed-in user’s permissions before accessing MongoDB. A separate worker handles scheduled reminders.

```mermaid
flowchart LR
    UI[React client] <-->|HTTP and Socket.IO| API[Node.js and Express]
    API <--> DB[(MongoDB)]
    API <--> Files[Private document storage]
    API <--> Services[Optional external services]
    Worker[Reminder worker] <--> DB
    Worker --> Delivery[Email and notifications]
```

The main folders are [src/](src/) for the React interface, [server/](server/) for backend logic, [test/](test/) for automated checks and [extension/](extension/) for the optional browser extension.

## Installation and execution

Use **Node.js 24**, npm and a running MongoDB instance. Local registration also needs an SMTP inbox to receive verification codes. The commands below use PowerShell and Docker for the two local services.

### 1. Install dependencies

Clone or download this repository. Open a terminal in the folder containing `package.json` and run the following commands for a fresh installation.

```powershell
npm ci
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Paste the generated value into `JWT_SECRET` in `.env`. Keep the remaining defaults for local development. The default database name is `shortlane`, the project’s earlier name.

### 2. Start MongoDB and a local email inbox

If these services are already running, skip their respective commands. Otherwise, run the following once with Docker running.

```powershell
docker run -d --name hirevia-db -p 127.0.0.1:27017:27017 -v hirevia-data:/data/db mongo:7
docker run -d --name hirevia-mail -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit
```

For Mailpit, leave `SMTP_HOST` blank, keep `SMTP_PORT=1025` and use `NODE_ENV=development`. After a restart, use `docker start hirevia-db hirevia-mail` to restart stopped containers.

### 3. Build and run Hirevia

```powershell
npm run build
npm run seed:demo
npm start
```

Open [Hirevia](http://127.0.0.1:3000), create a student account and enter the verification code from [Mailpit](http://127.0.0.1:8025). Mailpit captures development emails locally. The seed command loads fictional campus data and can be skipped if you only want the personal tracker.

For scheduled reminders, run `npm run worker` in a second terminal. Rebuild after frontend changes and restart the server after backend or environment changes.

> Keep `.env`, private uploads, credentials, `node_modules/` and `dist/` out of the public repository. Share only the configuration template in [.env.example](.env.example).

## Short demonstration

Use a newly verified student account after running `npm run seed:demo`.

1. Open **Campus Placements** and select **Start demo**. The demo adds seven sample applications to an empty dashboard.
2. Open **TCS — Systems Engineer** and select **Check Eligibility**. Review the sample student’s eligibility, then select **Apply Now** and confirm.
3. Return to the dashboard. **Total applications** should increase from seven to eight, and the completed registration should disappear from **Due Now**.
4. Go back to **Campus Placements**, open **Drive Messages**, star the confirmation and check the **Starred** view. Reload the page to verify the saved state.
5. On the dashboard, open **Upcoming Interviews** and **Offers** to inspect the linked records. Select **Hide demo** to return to the personal tracker.

All opportunities in this walkthrough are fictional. Applying in the demo sends no application to an employer. See the [campus demo guide](docs/campus-demo.md) for more scenarios.

## Testing

The following four focused tests passed during review. They cover interview counts, placement eligibility, Gmail callback validation and coding verdicts. Run them after installing dependencies.

```powershell
node --test --test-name-pattern="independent round counts|eligibility engine handles|gmailProvider pins|Judge0 output is compared" test/dashboard.test.js test/eligibility.test.js test/email-updates.test.js test/code-runner.test.js
```

| Command | Coverage and prerequisites |
| --- | --- |
| `npm test` | Full automated suite. Requires MongoDB. The default test database is `shortlane_test` on the local machine. |
| `npm run test:campus` | Campus API and browser workflows. Requires MongoDB, a built frontend and Google Chrome. |
| `npm run test:ai:live` | Live Gemini requests with a configured API key. |
| `npm run test:code:live` | Live submissions to a configured Judge0 service. |

Use a disposable test database. The live checks can skip when credentials or services are missing. A skipped check leaves that integration unverified.

## Known limitations

- The full MongoDB and browser suites were not independently rerun during this review. The four focused tests cover specific pieces of application logic.
- Gmail requires the same callback address in the server configuration and Google OAuth client. The local address is `http://127.0.0.1:3000/api/auth/gmail/callback`. Live consent and synchronization remain unverified. See the [Gmail setup guide](docs/gmail-inbox.md).
- Live AI features require `AI_API_KEY`. Setting `AI_PROVIDER=demo` produces simulated responses. Coding submissions require an isolated Judge0 service configured through `CODE_RUNNER_URL`.
- Job listings use sample data when no external feed is configured. The local server listens on `127.0.0.1`. Public deployment requires additional hosting and HTTPS configuration.

## Code0 usage experience

Code0 has not yet been used on Hirevia AI. The four activities below document independent checks completed with the project’s Node.js tests. They provide a baseline for a future Code0 review.

| Development activity | Independent verification and outcome | Question to investigate with Code0 |
| --- | --- | --- |
| Count interview rounds | Four applications produced five upcoming rounds. Only one fell on the current day in Kolkata. | How does [interviewRounds.js](interviewRounds.js) handle several rounds for one application and dates around midnight? |
| Check placement eligibility | A 7.5 CGPA with two backlogs qualified. A 7.49 CGPA or three backlogs failed the relevant rule. A missing grade required verification. | Where does the [eligibility engine](server/eligibilityEngine.js) distinguish a missing grade from a failed cutoff? |
| Diagnose Gmail connection | The supplied callback failed local validation. With dummy credentials, the expected local address passed. | Which checks in the [Gmail provider](server/gmailProvider.js) can stop authorization before Google opens? |
| Verify coding verdicts | A simulated Judge0 response marked a run as accepted. Hirevia compared the output against the expected answer and returned **Wrong Answer**. | Where does the [code runner](server/codeRunner.js) compare program output and decide the final verdict? |

## Author

**Mohammed Yahya Khan**  
B.Tech in Information Technology, Lords Institute of Engineering & Technology
