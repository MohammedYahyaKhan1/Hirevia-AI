import { useEffect, useRef, useState } from "react";

const path = "campus/demo";
export function useDemo(request, student) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const current = useRef(null);
  const saving = useRef(false);
  const timer = useRef();
  function accept(next, notice) {
    const last = current.current;
    if (last && next.version < last.version) return;
    if (last?.enabled && next.enabled && next.version > last.version) {
      const drive = next.drives.find(d => !last.drives.some(old => old.id === d.id));
      const message = next.inbox.find(m => !last.inbox.some(old => old.id === m.id));
      if (drive) notice = "New demo drive: " + drive.company + " · " + drive.role;
      else if (message) notice = "New demo message: " + message.subject;
    }
    current.current = next;
    setData(next);
    setError("");
    if (notice) {
      setToast(notice);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setToast(""), 3500);
    }
  }
  async function refresh() {
    try { accept(await request(path)); } catch (e) { setError(e.message); }
  }
  useEffect(() => {
    if (!student) return;
    refresh();
    const update = event => {
      if (event.detail > (current.current?.version ?? 0) && !saving.current) refresh();
    };
    const interval = setInterval(() => {
      if (!document.hidden && current.current?.enabled && !saving.current) refresh();
    }, 30000);
    window.addEventListener("campus-demo", update);
    window.addEventListener("focus", refresh);
    return () => {
      clearTimeout(timer.current);
      clearInterval(interval);
      window.removeEventListener("campus-demo", update);
      window.removeEventListener("focus", refresh);
    };
  }, [student]);
  async function run(action, id, notice) {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    try {
      const next = await request(path, "POST", { action, id, version: current.current.version,
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      accept(next, notice);
      return true;
    } catch (e) {
      await refresh();
      setError(e.message);
      return false;
    } finally { saving.current = false; setBusy(false); }
  }
  return { data, busy, error, toast, run, refresh };
}

const local = value => new Date(value).toLocaleDateString("sv-SE");
export function demoDashboard(data, today) {
  const items = [], interviews = [], offers = [], pending = [];
  if (data?.enabled) for (const d of data.drives) {
    const applicationId = "demo-" + d.id;
    const app = { _id: applicationId, demo: d.id, company: d.company + " · Demo", role: d.role,
      stage: "Applied", appliedDate: d.appliedDate, source: "Campus demo", tags: [] };
    if (!d.status) {
      if (d.canApply && local(d.deadline) <= today) pending.push({ app, date: local(d.deadline),
        action: "Register for drive", id: applicationId, overdue: local(d.deadline) < today });
      continue;
    }
    if (["Withdrawn","Rejected"].includes(d.status)) app.stage = "Closed";
    if (["Shortlisted","Assessment scheduled","Selected"].includes(d.status)) app.stage = "Screening";
    if (d.status === "Assessment scheduled") app.assessmentDate = local(d.start);
    if (d.status === "Interview scheduled") {
      app.stage = "Interview";
      interviews.push({ _id: applicationId, applicationId, start: d.start, status: "Scheduled",
        end: new Date(+new Date(d.start) + 3600000).toISOString(), mode: "Online", round: "Technical" });
    }
    if (d.status === "Offer received") {
      app.stage = "Offer";
      offers.push({ _id: applicationId, applicationId, annualCtc: d.lpa * 100000,
        offerDate: d.offerDate, acceptanceStatus: "Pending", acceptanceDeadline: d.offerDeadline });
    }
    items.push(app);
  }
  return { items, interviews, offers, pending };
}

// Keep samples separate from the server's pagination, exports and editable board.
export function filterDemo(items, f) {
  if (f.page !== "1" || f.tags.trim() || f.priority) return [];
  const query = f.q.trim().toLowerCase();
  const source = f.source.trim().toLowerCase();
  return items.filter(item => {
    if (f.stage && item.stage !== f.stage) return false;
    if (source && item.source.toLowerCase() !== source) return false;
    if (f.due && (f.due !== "none" || item.stage === "Closed")) return false;
    const date = item[f.dateField];
    if ((f.from || f.to) && (!date || date < f.from || (f.to && date > f.to))) return false;
    return [item.company,item.role].some(text => text.toLowerCase().includes(query));
  }).sort((a,b) => String(a[f.sort] || "").localeCompare(String(b[f.sort] || "")) * (f.order === "asc" ? 1 : -1));
}
