# Placement tracking API

All routes below use the authenticated account. Mutations require the existing X-Shortlane header and JSON body. IDs in JSON are strings. The server resolves owners from the session. Use an active verified student account for personal workflows and the authorized institution role for officer operations.

## Data ownership

| Collection | Relationship and authority |
| --- | --- |
| applications | Private ownerId, stage, version and timestamped history. A linked campusDriveId identifies the originating drive. isDemo identifies inbox samples. |
| campusDrives | Officer-managed posting, institution, deadline, package, role, location, eligibility and rounds. |
| driveApplications | Unique driveId plus studentId, trackerApplicationId, consent, frozen eligibility and drive snapshots. Withdrawal keeps the tracker. |
| driveSchedules | Officer-controlled slot and attendance. The corresponding interviews row has campusScheduleId. Present maps to Completed, absent to Missed. |
| driveResults | Published results feed the student's campus status. Selection alone does not imply acceptance of a financial offer. |
| interviews | One document per round, ownerId plus applicationId, UTC start/end and IANA time zone. A move updates the same ID. |
| offers | Owner and application reference, financial details, acceptance status, deadline and version. |
| notifications | Owner-scoped alerts with optional applicationId, driveId, offerId and decision. Starred stores bookmarks. |
| emailUpdates | Gmail provider message IDs are unique per owner and provider. Review stores appliedApplicationId and the application records emailReviewIds. |

## Requests

- GET /api/applications/dashboard?timeZone=Asia%2FKolkata returns items, interviews, offers, deadlines, timeZone and interviewCounts (today, upcoming, completed). Profile zone takes priority. Without a profile or request zone the API uses UTC. The React client supplies the browser zone. Date-only tasks run through the local day. Calendar instants use the same zone for grouping. Ongoing interviews remain visible until the exclusive end. Application-only interview history is a fallback when no rounds exist.
- PATCH /api/notifications/:id takes an action. Use save for Starred, dismiss for read and archived, apply for an open fictional drive in development, and accept for a linked pending offer. Accepted retries are safe. The last two actions require explicit user confirmation in the UI. The response includes notification and unreadCount. Accept records the decision privately and sends nothing to the employer.
- POST /api/campus/drives/:id/apply accepts resumeDocumentId and consentToShareResume set to true. Eligibility and deadlines are checked on the server. Duplicate or expired requests return 409. POST /api/campus/drives/:id/withdraw revokes access to the resume and cancels open campus calendar slots. Personal notes and previous rounds remain.
- POST /api/officer/drives/:id/schedules/bulk creates slots. PATCH /api/officer/schedules/:id/attendance records scheduled, present or absent. Personal interview routes reject edits to those slots.
- POST /api/interviews accepts applicationId, round, mode, start, end, timeZone, location, meetingLink, notes and outcome. Use local YYYY-MM-DDTHH:mm values. PUT /api/interviews/:id requires the current version and schedule. PATCH accepts version plus status (Completed, Attended, Missed or Cancelled). Retrieve the latest application version after scheduling.
- POST /api/offers accepts applicationId, company, role, compensation fields, acceptanceDeadline and acceptanceStatus. Pending is the default. Supply a stable Idempotency-Key for retries. Without a key, identical validated create payloads reuse the offer. PUT /api/offers/:id takes a full edited offer and version. Pending, Accepted, Declined and Expired are recorded explicitly. Linked offers supersede application-only deadline fields.
- POST /api/email-updates/scan uses the configured read-only Gmail connection. Review pending proposals with GET /api/email-updates. PATCH /api/email-updates/:id edits a draft. POST /api/email-updates/:id/confirm accepts action create or update, proposed fields and, for updates, applicationId and version. Optional schedule=true requires an Interview proposal with interviewDate and interviewTime. It creates a 60-minute slot using the profile or supplied timeZone. Registration reminders suggest explicit ISO dates. POST /api/email-updates/:id/reject leaves applications unchanged.

## Reliability and maintenance

Partial unique indexes on ownerId and sourceKey in applications, interviews and offers apply only to keyed rows. The server hashes source identities. History updates compare their event key atomically. The existing unique registration index and compensating cleanup guard competing campus submissions. Multi-collection operations on standalone MongoDB are separate writes. Interrupted requests can require a retry. Refresh before retrying version conflicts. A claimed Gmail review can resume with the same confirmation data.

Successful client requests invalidate dashboard and inbox data. The existing private Socket.IO room carries tracker:changed with a module name. Views reload owner-filtered data rather than trusting client event payloads. Active editors retain unsaved input. A conflicting write can require reopening the editor.

Preview missing links with the following command from the project folder.

    node --env-file-if-exists=.env server/backfill-tracking.js

If needed, stop writers, take a backup and repeat with --apply. This adds indexes, links previously applied demo samples and projects submitted campus slots. It skips missing registrations and possible manual round matches. It never deletes applications. Review skipped cases before making manual changes. A linked calendar can queue external synchronization for backfilled slots.

The separate Campus Demo simulator retains its private scenario store and simulated dashboard rows. Resetting demo notifications does not delete created applications. A newly generated fictional drive has a new notification ID.
