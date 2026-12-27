import test from "node:test";
import assert from "node:assert/strict";
import { interviewSummary } from "../interviewRounds.js";
import { dashboardLists } from "../src/dashboard.js";

const now = new Date(2026, 5, 2, 11);
const app = { _id: "a", stage: "Interview", followUp: "2026-06-02", deadline: "2026-06-01" };
const data = { items: [app], interviews: [], offers: [] };
test("empty dashboard and all stages", () => {
  assert.deepEqual(dashboardLists({ ...data, items: [] }, now), [[], [], [], []]);
  const items = ["Applied", "Screening", "Interview", "Offer", "Closed"].map((stage, _id) => ({ stage, _id }));
  assert.deepEqual(dashboardLists({ ...data, items }, now).map(rows => rows.length), [5, 0, 1, 0]);
});
test("interview order, local today, ended and cancelled rounds", () => {
  const interviews = ["Scheduled", "Cancelled", "Rejected", "Attended", "Completed", "Scheduled", "Scheduled"].map((status, i) =>
    ({ applicationId: "a", _id: i, status, start: new Date(2026, 5, 2, [23,14,14,14,14,9,12][i]).toISOString() }));
  const rows = dashboardLists({ ...data, interviews }, now)[1];
  assert.deepEqual(rows.map(r => r.id), [6, 0]);
  assert.ok(rows.every(r => r.today));
  assert.equal(dashboardLists({ ...data, interviews: interviews.slice(1, 5) }, now)[1].length, 0);
});
test("accepted and pending offers replace stage fallback and only pending responses are due", () => {
  const offers = ["Pending", "Accepted"].map(acceptanceStatus => ({ applicationId: "a", acceptanceStatus, acceptanceDeadline: "2026-06-02" }));
  const lists = dashboardLists({ ...data, items: [{ _id: "a", stage: "Offer" }], offers }, now);
  assert.deepEqual(lists[2].map(r => r.acceptanceStatus), ["Pending", "Accepted"]);
  assert.equal(lists[3].length, 1);
});
test("overdue before today and future, ignoring completed and closed", () => {
  const items = [app, { ...app, stage: "Closed" }, { ...app, stage: "Completed" }, { followUp: "2026-06-03" }];
  assert.deepEqual(dashboardLists({ ...data, items }, now)[3].map(r => r.overdue), [true, false, false]);
});

test("independent round counts across applications and profile midnight", () => {
  const items = ["A","B","C","D"].map(_id => ({ _id, stage: "Closed", interviewStatus: "Attended" }));
  const interviews = [
    ["Completed", "Scheduled"], ["Scheduled", "Rescheduled", "Scheduled"],
    ["Completed", "Attended"], ["Cancelled", "Scheduled"],
  ].flatMap((statuses, i) => statuses.map((status, j) => ({
    _id: items[i]._id + j, applicationId: items[i]._id, status,
    start: j === 0 ? "2026-06-02T18:29Z" : "2026-06-02T18:30Z",
  })));
  const rows = dashboardLists({ items, interviews, offers: [], timeZone: "Asia/Kolkata" }, new Date("2026-06-02T18:00Z"))[1];
  assert.deepEqual(items.map(app => rows.filter(r => r.app === app).length), [1,3,0,1]);
  assert.deepEqual(rows.filter(r => r.today).map(r => r.id), ["B0"]);
});

test("legacy records remain visible without inventing scheduled rounds", () => {
  const items = [app, { _id: "b", stage: "Applied", interviewStatus: "Scheduled" },
    { _id: "c", interviewStatus: "Attended" }];
  const summary = interviewSummary(items, [], now);
  assert.deepEqual(summary.pending.map(r => r.id), ["a", "b"]);
  assert.deepEqual(summary.counts, { today: 0, upcoming: 0, completed: 1 });
});

test("in-progress rounds end at the exclusive end instant", () => {
  const start = "2026-06-02T10:00Z", end = "2026-06-02T10:30Z";
  const rounds = [{ applicationId: "a", _id: "r", status: "Rescheduled", start, end }];
  const counts = instant => interviewSummary([app], rounds, new Date(instant), "UTC").counts;
  assert.deepEqual(counts(start), { today: 1, upcoming: 1, completed: 0 });
  assert.deepEqual(counts(end), { today: 0, upcoming: 0, completed: 0 });
});

test("Due Now joins registration, follow-up, offer and interview deadlines in profile time", () => {
  const data = {timeZone:"Asia/Kolkata",items:[{_id:"a",stage:"Offer",followUp:"2026-06-01",deadline:"2026-06-08"}],
    offers:[{_id:"pending",applicationId:"a",acceptanceDeadline:"2026-06-04",acceptanceStatus:"Pending"},
      {_id:"done",applicationId:"a",acceptanceDeadline:"2026-06-02",acceptanceStatus:"Accepted"}],
    interviews:[{_id:"r",applicationId:"a",start:"2026-06-02T18:30:00Z",round:"Panel",status:"Scheduled"}],
    deadlines:[{_id:"d",companyName:"Drive",deadline:"2026-06-02T18:29:00Z"}]};
  const rows = dashboardLists(data,new Date("2026-06-02T18:00:00Z"))[3];
  assert.deepEqual(rows.map(r=>r.id),["a:Follow up","drive:d","interview:r","offer:pending","a:Application deadline"]);
  assert.deepEqual(rows.map(r=>r.category),["Overdue","Due today","Upcoming","Upcoming","Upcoming"]);
});

test("failed mutations do not announce success or change frontend state", async () => {
  const {withInvalidation} = await import("../src/invalidation.js");
  const events = new EventTarget();
  const paths = [];
  events.addEventListener("shortlane:change",e=>paths.push(e.detail));
  await assert.rejects(withInvalidation(async()=>{throw Error("stale");},"offers/1","PUT",events),/stale/);
  await withInvalidation(async()=>[], "offers", "GET", events);
  assert.deepEqual(paths,[]);
  assert.equal(await withInvalidation(async()=>42,"notifications/1","PATCH",events),42);
  assert.deepEqual(paths,["notifications/1"]);
});
