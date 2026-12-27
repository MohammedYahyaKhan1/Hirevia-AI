import { createHash, randomUUID } from "node:crypto";
import { decrypt } from "./security.js";

export function queued(calendar) {
  if (!calendar) return {};
  return { sync: { generation: calendar.generation, attempts: 0, next: new Date(),
    state: calendar.expired ? "failed" : "pending" } };
}

const status = err => err.response?.status;
async function reconcile(send, id, item, application) {
  if (item.status === "Cancelled" || !application) {
    try { await send("DELETE", id); }
    catch (err) { if (![404, 410].includes(status(err))) throw err; }
    return;
  }
  const event = {
    summary: application.company + " / " + item.round,
    location: item.meetingLink || item.location || "",
    start: { dateTime: item.start.toISOString(), timeZone: item.timeZone },
    end: { dateTime: item.end.toISOString(), timeZone: item.timeZone },
    visibility: "private",
  };
  if (item.externalEventId) {
    try { return await send("PATCH", id, event); }
    catch (err) { if (status(err) !== 404) throw err; }
  }
  try { await send("POST", id, { ...event, id }); }
  catch (err) {
    // An insert can succeed even when its response never reached us.
    if (status(err) !== 409) throw err;
    await send("PATCH", id, event);
  }
}

// Each interview is its own durable job. A lease survives edits, but completion
// only acknowledges the version and grant that the worker actually processed.
export async function runCalendarJob({ interviews, users, applications }, provider) {
  if (!provider) return false;
  const now = new Date();
  const lease = randomUUID();
  const item = await interviews.findOneAndUpdate({
    "sync.state": "pending", "sync.next": { $lte: now },
    $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
  }, { $set: { lease, leaseUntil: new Date(Date.now() + 120000) } },
  { sort: { "sync.next": 1 }, returnDocument: "after" });
  if (!item) return false;
  const { ownerId, version, sync } = item;
  const lock = { _id: item._id, ownerId, lease };
  const current = { ...lock, version, "sync.generation": sync.generation };
  const grant = { _id: ownerId, "calendar.generation": sync.generation,
    role: "student", emailVerified: true };
  try {
    const user = await users.findOne(grant, { projection: { calendar: 1 } });
    if (!user) {
      await interviews.updateOne(current, { $unset: { sync: "" } });
      return true;
    }
    if (user.calendar.expired) {
      await interviews.updateOne(current, { $set: { "sync.state": "failed" } });
      return true;
    }
    const id = item.externalEventId || createHash("sha256").update("shortlane/" + ownerId + "/" + item._id).digest("hex");
    const application = await applications.findOne({ _id: item.applicationId, ownerId }, { projection: { company: 1 } });
    const refresh = decrypt(provider.key, "calendar:" + ownerId, user.calendar.box);
    const claim = await interviews.updateOne(current, { $set: { externalEventId: id } });
    if (!claim.matchedCount) return true;
    await reconcile((...args) => provider.send(refresh, ...args), id, item, application);
    await interviews.updateOne(current, { $set: { "sync.state": "synced" } });
  } catch (err) {
    const expired = status(err) === 401 || err.response?.data?.error === "invalid_grant";
    const attempts = sync.attempts + 1;
    if (expired) {
      await users.updateOne(grant, { $set: { "calendar.expired": true } });
      await interviews.updateMany({ ownerId, "sync.generation": sync.generation, "sync.state": "pending" },
        { $set: { "sync.state": "failed" } });
    } else {
      const quota = status(err) === 403 && err.response?.data?.error?.errors?.some(e =>
        ["rateLimitExceeded", "userRateLimitExceeded"].includes(e.reason));
      const retry = attempts < 5 && (quota || !status(err) || [408, 429].includes(status(err)) || status(err) >= 500);
      await interviews.updateOne(current, { $set: {
        "sync.attempts": attempts, "sync.state": retry ? "pending" : "failed",
        "sync.next": new Date(Date.now() + 10000 * 2 ** (attempts - 1)),
      } });
    }
  } finally {
    await interviews.updateOne(lock, { $unset: { lease: "", leaseUntil: "" } });
  }
  return true;
}

export function startCalendarWorker(db, provider) {
  if (!provider) return () => {};
  let stopped = false, timer;
  async function tick() {
    let delay = 3000;
    try { if (await runCalendarJob(db, provider)) delay = 300; }
    catch { console.error("Calendar queue unavailable."); }
    if (!stopped) timer = setTimeout(tick, delay);
  }
  tick();
  return () => { stopped = true; clearTimeout(timer); };
}
