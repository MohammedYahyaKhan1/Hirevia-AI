import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "./auth.js";
import { smtpMailbox } from "./mail.js";
import { webPushAdapter } from "./push.js";
import { createNotificationService } from "./notifications.js";
import { scheduler } from "./scheduler.js";

const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane",
  { serverSelectionTimeoutMS: 5000 });
let stopping = false;
let wake;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  stopping = true;
  wake?.();
});

try {
  await client.connect();
  const db = collections(client.db());
  const mailbox = smtpMailbox();
  const notifications = createNotificationService(db, {
    mailbox,
    push: webPushAdapter(),
    env: process.env,
  });
  const worker = scheduler(db, mailbox, () => new Date(), {
    onDeliver: async ({ ownerId, job, target }) => {
      await notifications.notify({
        ownerId,
        category: job.event === "daily" || job.event === "weekly" ? "goals" : "reminders",
        title: target.label || "Hirevia AI reminder",
        body: target.text,
        lockScreenText: "You have a reminder waiting in Hirevia AI.",
        link: job.event?.startsWith("interview/") ? "/?calendar=1" : "/",
        dedupeKey: job.event?.startsWith("interview/")
          ? "upcoming:" + job.event.slice(10) + ":" + Date.parse(job.occurrence)
          : "reminder:" + job._id,
        skipEmail: true,
      });
    },
  });
  await ensureIndexes(db);
  console.log("Reminder worker ready.");
  let nextScan = 0;
  while (!stopping) {
    try {
      if (Date.now() >= nextScan) {
        nextScan = Date.now() + 30000;
        await worker.schedule();
      }
      if (!stopping && await worker.deliverOne()) continue;
    } catch {
      console.error("Reminder queue unavailable. Retrying.");
    }
    if (!stopping) await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      wake = () => { clearTimeout(timer); resolve(); };
    });
  }
} catch {
  console.error("Reminder worker startup failed. Check MongoDB and mail settings.");
  process.exitCode = 1;
} finally {
  await client.close();
}
