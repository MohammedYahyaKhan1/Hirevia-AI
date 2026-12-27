import { Scale, SlidersHorizontal, Pencil, Trash2 } from "lucide-react";
import { PageControls } from "./page-controls.jsx";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


const WEIGHT_LABELS = {
  fixedPay: "Fixed pay",
  annualCtc: "Annual CTC",
  monthlyTakeHome: "Stated monthly take-home",
  relocation: "Relocation cost / local",
  workMode: "Work mode",
  bond: "Bond duration",
};

const EMPTY_FORM = {
  applicationId: "",
  company: "",
  role: "",
  annualCtc: "",
  fixedPay: "",
  variablePay: "",
  monthlyTakeHome: "",
  workDaysPerWeek: "",
  location: "",
  requiresRelocation: false,
  relocationCost: "",
  workMode: "hybrid",
  bondMonths: "0",
  benefits: "",
  offerDate: "", acceptanceStatus: "", acceptanceDeadline: "",
  notes: "",
};

const fmtInr = (val) =>
  val === null || val === undefined ? "Not stated" : `INR ${new Intl.NumberFormat("en-IN").format(val)}`;

export default function Offers({ request, close, target }) {
  const [page,setPage] = useState(1);
  const [data, setData] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [weights, setWeights] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const result = await request("offers?limit=10&page="+page+(target?.offerId && page===1 ? "&focus="+target.offerId : ""));
      setData(result);
      setWeights(result.weights);
      setForm((curr) =>
        curr.applicationId || !result.applications.length
          ? curr
          : {
              ...curr,
              applicationId: result.applications[0].id,
              company: result.applications[0].company,
              role: result.applications[0].role,
            },
      );
    } catch (e) {
      setError(e.message || "Unable to load offers.");
    } finally {
      setLoading(false);
    }
  }, [request, page]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    function incoming(event) {
      if (!busy && ["offers","notifications","applications"].includes(event.detail)) load();
    }
    window.addEventListener("shortlane:remote", incoming);
    return () => window.removeEventListener("shortlane:remote", incoming);
  }, [load,busy]);

  const weightSum = weights ? Object.values(weights).reduce((s, n) => s + Number(n || 0), 0) : 0;

  function onSelectApp(appId) {
    const chosen = data?.applications?.find((a) => a.id === appId);
    setForm((prev) => ({
      ...prev,
      applicationId: appId,
      company: chosen?.company || prev.company,
      role: chosen?.role || prev.role,
    }));
  }

  const opened = React.useRef(null);
  useEffect(() => {
    if (!target?.offerId || !data || opened.current === target.offerId) return;
    opened.current = target.offerId;
    const selected = data.offers.find(o => o.id === target.offerId);
    if (selected) startEdit(selected);
    else setError("Offer no longer available.");
  }, [data, target]);

  function startEdit(offer) {
    setEditingId(offer.id);
    setForm({
      version: offer.version, applicationId: offer.applicationId,
      company: offer.company,
      role: offer.role,
      annualCtc: offer.annualCtc ?? "",
      fixedPay: offer.fixedPay ?? "",
      variablePay: offer.variablePay ?? "",
      monthlyTakeHome: offer.monthlyTakeHome ?? "",
      workDaysPerWeek: offer.workDaysPerWeek ?? "",
      location: offer.location || "",
      requiresRelocation: Boolean(offer.requiresRelocation),
      relocationCost: offer.relocationCost ?? "",
      workMode: offer.workMode || "any",
      bondMonths: offer.bondMonths ?? "",
      benefits: offer.benefits || "",
      offerDate: offer.offerDate || "", acceptanceStatus: offer.acceptanceStatus || "",
      acceptanceDeadline: offer.acceptanceDeadline || "",
      notes: offer.notes || "",
    });
  }

  function resetForm() {
    setEditingId(null);
    const first = data?.applications?.[0];
    setForm({
      ...EMPTY_FORM,
      applicationId: first?.id || "",
      company: first?.company || "",
      role: first?.role || "",
    });
  }

  async function saveOffer(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      if (editingId) {
        await request("offers/" + editingId, "PUT", form);
        setNotice("Offer updated. Comparison and reminder deadlines refreshed.");
      } else {
        await request("offers", "POST", form);
        setNotice("Offer saved privately. Any acceptance deadline feeds into Reminders.");
      }
      resetForm();
      await load();
    } catch (e) {
      setError(e.message || "Could not save offer.");
    } finally {
      setBusy(false);
    }
  }

  async function removeOffer(id) {
    setError("");
    setNotice("");
    try {
      await request("offers/" + id, "DELETE");
      if (editingId === id) resetForm();
      setNotice("Offer deleted.");
      await load();
    } catch (e) {
      setError(e.message || "Could not delete offer.");
    }
  }

  async function saveWeights(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const payload = Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Number(v)]));
      const res = await request("offers/weights", "PUT", payload);
      setData((prev) => ({ ...prev, weights: res.weights, comparison: res.comparison.filter(o=>prev.offers.some(row=>row.id===o.offerId)) }));
      setNotice("Comparison weights saved and offers re-ranked.");
    } catch (e) {
      setError(e.message || "Could not save weights.");
    } finally {
      setBusy(false);
    }
  }

  const update = (key, val) => setForm((prev) => ({ ...prev, [key]: val }));
  const offerById = new Map((data?.offers || []).map((o) => [o.id, o]));

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Scale size={15} aria-hidden="true" /> Offers</span>
        </div>
      </header>
      <main className="wrap settings offers-page">
        <div className="line settings-title">
          <div>
            <h1>Offer comparison</h1>
            <p className="muted">
              Compare private offers side by side in INR with custom weights. Monthly take-home is never inferred from CTC.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}

        {loading && !data ? (
          <p role="status">Loading offers...</p>
        ) : data && (
          <>
            <article className="profile-section">
              <h2>{editingId ? "Edit offer" : "Add private offer"}</h2>
              {data.applications.length === 0 ? (
                <p className="muted">Add an application first so you can link an offer to it.</p>
              ) : (
                <form onSubmit={saveOffer}>
                  <div className="profile-grid">
                    <label>
                      Linked application *
                      <select required disabled={!!editingId} value={form.applicationId} onChange={(e) => onSelectApp(e.target.value)}>
                        {data.applications.map((a) => (
                          <option key={a.id} value={a.id}>{a.company} — {a.role}</option>
                        ))}
                      </select>
                    </label>
                    <label>Company *<input required maxLength={80} value={form.company} onChange={(e) => update("company", e.target.value)} /></label>
                    <label>Role *<input required maxLength={100} value={form.role} onChange={(e) => update("role", e.target.value)} /></label>
                    <label>Annual CTC (INR)<input type="number" min="0" step="1" value={form.annualCtc} onChange={(e) => update("annualCtc", e.target.value)} /></label>
                    <label>Fixed pay (INR/yr)<input type="number" min="0" step="1" value={form.fixedPay} onChange={(e) => update("fixedPay", e.target.value)} /></label>
                    <label>Variable pay (INR/yr)<input type="number" min="0" step="1" value={form.variablePay} onChange={(e) => update("variablePay", e.target.value)} /></label>
                    <label>
                      Stated monthly take-home (INR)
                      <input type="number" min="0" step="1" placeholder="Leave blank if unstated" value={form.monthlyTakeHome} onChange={(e) => update("monthlyTakeHome", e.target.value)} />
                    </label>
                    <label>Work days / week<input type="number" min="1" max="7" step="1" value={form.workDaysPerWeek} onChange={(e) => update("workDaysPerWeek", e.target.value)} /></label>
                    <label>Location<input maxLength={100} value={form.location} onChange={(e) => update("location", e.target.value)} /></label>
                    <label>
                      Work mode
                      <select value={form.workMode} onChange={(e) => update("workMode", e.target.value)}>
                        <option value="remote">Remote</option>
                        <option value="hybrid">Hybrid</option>
                        <option value="onsite">On-site</option>
                        <option value="any">Any</option>
                      </select>
                    </label>
                    <label>Bond (months)<input type="number" min="0" max="60" step="1" value={form.bondMonths} onChange={(e) => update("bondMonths", e.target.value)} /></label>
                    <label>Offer date<input type="date" value={form.offerDate} onChange={e => update("offerDate", e.target.value)} /></label>
                    <label>Acceptance status<select value={form.acceptanceStatus} onChange={e => update("acceptanceStatus", e.target.value)}>
                      <option value="">Not recorded</option>
                      {["Pending", "Accepted", "Declined", "Expired"].map(status => <option key={status}>{status}</option>)}
                    </select></label>
                    <label>Acceptance deadline<input type="date" value={form.acceptanceDeadline} onChange={(e) => update("acceptanceDeadline", e.target.value)} /></label>
                  </div>

                  <label className="letter-consent-check">
                    <input type="checkbox" checked={form.requiresRelocation} onChange={(e) => update("requiresRelocation", e.target.checked)} />
                    Requires relocation
                  </label>
                  {form.requiresRelocation && (
                    <label className="skill-adhoc-label">
                      Estimated relocation cost (INR)
                      <input type="number" min="0" step="1" value={form.relocationCost} onChange={(e) => update("relocationCost", e.target.value)} />
                    </label>
                  )}
                  <label className="skill-adhoc-label">Benefits<input maxLength={500} value={form.benefits} onChange={(e) => update("benefits", e.target.value)} /></label>
                  <label className="skill-adhoc-label">Notes<textarea rows={2} maxLength={1000} value={form.notes} onChange={(e) => update("notes", e.target.value)} /></label>
                  <div className="notif-actions-row">
                    <button type="submit" className="primary" disabled={busy}>{editingId ? "Update offer" : "Save offer"}</button>
                    {editingId && <button type="button" onClick={resetForm}>Cancel</button>}
                  </div>
                </form>
              )}
            </article>

            <PageControls meta={data.pagination} go={setPage} busy={loading || busy} />
            {data.offers.length > 0 && (
              <>
                <article className="profile-section">
                  <details>
                    <summary className="rec-weights-summary">
                      <SlidersHorizontal size={15} aria-hidden="true" /> Adjust comparison weights (total: {weightSum}/100)
                    </summary>
                    <form onSubmit={saveWeights} className="rec-weights-form">
                      <div className="profile-grid">
                        {Object.entries(WEIGHT_LABELS).map(([key, label]) => (
                          <label key={key}>
                            {label}
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="1"
                              value={weights[key]}
                              onChange={(e) => setWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                            />
                          </label>
                        ))}
                      </div>
                      <button type="submit" className="primary" disabled={busy || weightSum !== 100}>
                        Save weights &amp; re-rank
                      </button>
                    </form>
                  </details>
                </article>

                <article className="profile-section">
                  <h2>Side-by-side comparison (INR)</h2>
                  <p className="muted">Ties share the same rank. Missing fields are flagged and never estimated from CTC.</p>
                  <div className="analytics-scroll">
                    <table className="doc-stats-table offer-compare-table">
                      <thead>
                        <tr>
                          <th scope="col">Criterion</th>
                          {data.comparison.map((c) => (
                            <th scope="col" key={c.offerId}>
                              <strong>#{c.rank} {c.company}</strong>
                              <span className="muted">{c.role}</span>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <th scope="row">Weighted score</th>
                          {data.comparison.map((c) => <td key={c.offerId}><strong>{c.totalScore}/100</strong></td>)}
                        </tr>
                        <tr>
                          <th scope="row">Annual CTC</th>
                          {data.comparison.map((c) => <td key={c.offerId}>{fmtInr(offerById.get(c.offerId)?.annualCtc)}</td>)}
                        </tr>
                        <tr>
                          <th scope="row">1st-year net (CTC − relocation)</th>
                          {data.comparison.map((c) => <td key={c.offerId}>{fmtInr(c.netFirstYearCtc)}</td>)}
                        </tr>
                        <tr>
                          <th scope="row">Fixed pay</th>
                          {data.comparison.map((c) => <td key={c.offerId}>{fmtInr(offerById.get(c.offerId)?.fixedPay)}</td>)}
                        </tr>
                        <tr>
                          <th scope="row">Variable pay</th>
                          {data.comparison.map((c) => <td key={c.offerId}>{fmtInr(offerById.get(c.offerId)?.variablePay)}</td>)}
                        </tr>
                        <tr>
                          <th scope="row">Stated monthly take-home</th>
                          {data.comparison.map((c) => <td key={c.offerId}>{fmtInr(offerById.get(c.offerId)?.monthlyTakeHome)}</td>)}
                        </tr>
                        <tr>
                          <th scope="row">Relocation</th>
                          {data.comparison.map((c) => {
                            const o = offerById.get(c.offerId);
                            return <td key={c.offerId}>{o?.requiresRelocation ? fmtInr(o.relocationCost) : "Local (none)"}</td>;
                          })}
                        </tr>
                        <tr>
                          <th scope="row">Work mode / days</th>
                          {data.comparison.map((c) => {
                            const o = offerById.get(c.offerId);
                            return <td key={c.offerId}>{o?.workMode} {o?.workDaysPerWeek ? `(${o.workDaysPerWeek}d/wk)` : ""}</td>;
                          })}
                        </tr>
                        <tr>
                          <th scope="row">Bond</th>
                          {data.comparison.map((c) => {
                            const o = offerById.get(c.offerId);
                            return <td key={c.offerId}>{o?.bondMonths !== null ? `${o.bondMonths} mo` : "Not stated"}</td>;
                          })}
                        </tr>
                        <tr>
                          <th scope="row">Acceptance deadline</th>
                          {data.comparison.map((c) => <td key={c.offerId}>{offerById.get(c.offerId)?.acceptanceDeadline || "Not set"}</td>)}
                        </tr>
                        <tr>
                          <th scope="row">Missing fields</th>
                          {data.comparison.map((c) => (
                            <td key={c.offerId} className="muted">
                              {c.missingFields.length ? c.missingFields.join(", ") : "None"}
                            </td>
                          ))}
                        </tr>
                        <tr>
                          <th scope="row">Actions</th>
                          {data.comparison.map((c) => {
                            const o = offerById.get(c.offerId);
                            return (
                              <td key={c.offerId}>
                                <div className="offer-cell-actions">
                                  <button type="button" onClick={() => startEdit(o)}><Pencil size={14} aria-hidden="true" /> Edit</button>
                                  <button type="button" className="danger" onClick={() => removeOffer(o.id)}><Trash2 size={14} aria-hidden="true" /> Delete</button>
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </article>
              </>
            )}
          </>
        )}
      </main>
    </>
  );
}
