import React, { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";

const CATEGORIES = ["", "auth", "role", "document", "drive", "eligibility", "export", "result", "audit"];
const OUTCOMES = ["", "success", "denied", "error"];

export default function AuditLogsViewer({ request }) {
  const [filters, setFilters] = useState({
    category: "",
    outcome: "",
    actorEmail: "",
    requestId: "",
    from: "",
    to: "",
  });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [retention, setRetention] = useState(null);
  const [retentionInput, setRetentionInput] = useState("90");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (activeFilters = filters, activePage = page) => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(activePage), limit: "25" });
    for (const [k, v] of Object.entries(activeFilters)) {
      if (v) params.set(k, v);
    }
    try {
      const [logsData, retData] = await Promise.all([
        request("admin/audit-logs?" + params.toString()),
        request("admin/audit-logs/retention"),
      ]);
      setData(logsData);
      setRetention(retData);
      setRetentionInput(String(retData.retentionDays));
    } catch (e) {
      setError(e.message || "Unable to load audit logs.");
    } finally {
      setLoading(false);
    }
  }, [request, filters, page]);

  useEffect(() => {
    load(filters, page);
  }, [page]);

  async function saveRetention(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request("admin/audit-logs/retention", "PUT", {
        retentionDays: Number(retentionInput),
      });
      setRetention((prev) => ({ ...prev, retentionDays: res.retentionDays }));
      setNotice(`Retention policy updated to ${res.retentionDays} days.`);
      await load(filters, page);
    } catch (e) {
      setError(e.message || "Could not update retention policy.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Application audit logs">
      <p className="campus-privacy">
        <ShieldCheck size={17} aria-hidden="true" />
        <span>Audit logs are strictly append-only and cannot be edited or deleted. Secrets, resume contents, and message text are automatically redacted.</span>
      </p>

      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <article className="profile-section">
        <h2>Retention settings</h2>
        <form className="campus-inline-form" onSubmit={saveRetention}>
          <label>
            Retain logs for (days)
            <input
              type="number"
              required
              min={retention?.minDays ?? 7}
              max={retention?.maxDays ?? 3650}
              step="1"
              value={retentionInput}
              onChange={(e) => setRetentionInput(e.target.value)}
            />
          </label>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Saving..." : "Update retention"}
          </button>
        </form>
      </article>

      <article className="profile-section">
        <h2>Filter audit events</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            load(filters, 1);
          }}
        >
          <div className="profile-grid">
            <label>Category
              <select value={filters.category} onChange={(e) => setFilters({ ...filters, category: e.target.value })}>
                {CATEGORIES.map((c) => <option key={c || "all"} value={c}>{c || "All categories"}</option>)}
              </select>
            </label>
            <label>Outcome
              <select value={filters.outcome} onChange={(e) => setFilters({ ...filters, outcome: e.target.value })}>
                {OUTCOMES.map((o) => <option key={o || "all"} value={o}>{o || "All outcomes"}</option>)}
              </select>
            </label>
            <label>Actor email
              <input value={filters.actorEmail} onChange={(e) => setFilters({ ...filters, actorEmail: e.target.value })} placeholder="user@example.org" />
            </label>
            <label>Request ID
              <input value={filters.requestId} onChange={(e) => setFilters({ ...filters, requestId: e.target.value })} placeholder="UUID or X-Request-Id" />
            </label>
            <label>From date
              <input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
            </label>
            <label>To date
              <input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
            </label>
          </div>
          <div className="campus-actions-row">
            <button type="submit" className="primary" disabled={loading}>Apply filters</button>
            <button
              type="button"
              onClick={() => {
                const blank = { category: "", outcome: "", actorEmail: "", requestId: "", from: "", to: "" };
                setFilters(blank);
                setPage(1);
                load(blank, 1);
              }}
            >
              Reset
            </button>
          </div>
        </form>
      </article>

      <article className="profile-section">
        <h2>Audit records ({data?.total ?? 0})</h2>
        {loading && <p role="status">Loading audit logs...</p>}
        {!loading && data && !data.items.length && (
          <p className="muted">No audit events match the selected filters.</p>
        )}
        {!loading && data && data.items.length > 0 && (
          <>
            <div className="campus-table-wrap">
              <table className="campus-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Actor</th>
                    <th>Scope</th>
                    <th>Action</th>
                    <th>Target</th>
                    <th>Outcome</th>
                    <th>Request ID</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr key={item.id}>
                      <td>{new Date(item.createdAt).toLocaleString("en-IN")}</td>
                      <td>
                        <div>{item.actorEmail || "anonymous"}</div>
                        <div className="muted">{item.actorRole}</div>
                      </td>
                      <td>{item.scope}</td>
                      <td>
                        <strong>{item.action}</strong>
                        <div className="muted">{item.category}</div>
                      </td>
                      <td>{item.targetType}{item.targetId ? ": " + item.targetId.slice(0, 14) : ""}</td>
                      <td><span className={"campus-badge " + (item.outcome === "success" ? "active" : item.outcome === "denied" ? "revoked" : "pending")}>{item.outcome}</span></td>
                      <td><code>{item.requestId}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="global-search-pager">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <span className="muted">Page {page}</span>
              <button type="button" disabled={!data.hasMore} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          </>
        )}
      </article>
    </section>
  );
}
