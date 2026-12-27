# Hirevia AI Job Clipper (Manifest V3)

A minimal browser extension that reads visible job details or `JobPosting` JSON-LD **only** when you click **Read current page**. It requests `activeTab`, `scripting`, and `storage` permissions with no broad host permissions and no background browsing history collection.

## Local installation (Chrome / Edge)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `shortlane/extension/`.
4. In Hirevia AI, open **Browser extension** and create a limited, revocable `jobs:save` token.
5. Click the extension toolbar icon, open **Connection settings**, enter your Hirevia AI origin (e.g. `http://127.0.0.1:3000`) and paste the token.
6. Visit a job posting page (or serve `fixtures/sample-job-posting.html` over HTTP), click **Read current page**, edit any missing fields, and click **Save job** (or **Cancel** to discard).
