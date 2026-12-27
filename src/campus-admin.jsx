import { Shield, Building2, Users, Activity, FileSearch, ShieldCheck } from "lucide-react";
import React, { useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";

import AuditLogsViewer from "./audit-logs.jsx";

const TABS = [
  ["overview", "Overview", Shield],
  ["institutions", "Institutions", Building2],
  ["memberships", "Memberships", Users],
  ["companies", "Companies", Building2],
  ["activity", "Activity", Activity],
  ["auditLogs", "Audit logs", FileSearch],
];

const BLANK_INST = { name: "", domain: "" };
const BLANK_MEM = { email: "", role: "student", status: "active", institutionId: "" };
const BLANK_COMPANY = { name: "", website: "", roles: "", eligibility: "", recruitmentRounds: "" };

export default function CampusAdmin({ request, user, logout, canStudent, switchToStudent, canOfficer, switchToOfficer }) {
  const [tab, setTab] = useState("overview");
  const [overview, setOverview] = useState(null);
  const [institutions, setInstitutions] = useState([]);
  const [memberships, setMemberships] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [activity, setActivity] = useState([]);
  const [instForm, setInstForm] = useState(BLANK_INST);
  const [memForm, setMemForm] = useState(BLANK_MEM);
  const [companyForm, setCompanyForm] = useState(BLANK_COMPANY);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadTab(activeTab = tab) {
    setLoading(true);
    setError("");
    try {
      if (activeTab === "overview") setOverview(await request("admin/overview"));
      else if (activeTab === "institutions") setInstitutions((await request("admin/institutions")).items || []);
      else if (activeTab === "memberships") {
        const [mems, insts] = await Promise.all([request("admin/memberships"), request("admin/institutions")]);
        setMemberships(mems.items || []);
        setInstitutions(insts.items || []);
      } else if (activeTab === "companies") setCompanies((await request("admin/companies")).items || []);
      else if (activeTab === "activity") setActivity((await request("admin/activity")).items || []);
      else if (activeTab === "auditLogs") return;
    } catch (e) {
      setError(e.message || "Unable to load admin data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTab(tab);
  }, [tab]);

  async function createInstitution(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("admin/institutions", "POST", instForm);
      setInstForm(BLANK_INST);
      setNotice("Institution created.");
      await loadTab("institutions");
    } catch (e) {
      setError(e.message || "Could not create institution.");
    } finally {
      setBusy(false);
    }
  }

  async function assignMembership(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("admin/memberships", "POST", {
        ...memForm,
        institutionId: memForm.role === "admin" && !memForm.institutionId ? null : memForm.institutionId,
      });
      setMemForm(BLANK_MEM);
      setNotice("Membership saved.");
      await loadTab("memberships");
    } catch (e) {
      setError(e.message || "Could not save membership.");
    } finally {
      setBusy(false);
    }
  }

  async function patchMembership(id, patch) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("admin/memberships/" + id, "PATCH", patch);
      setNotice("Membership updated.");
      await loadTab("memberships");
    } catch (e) {
      setError(e.message || "Could not update membership.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCompany(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("admin/companies", "POST", {
        name: companyForm.name,
        website: companyForm.website,
        roles: companyForm.roles,
        eligibility: companyForm.eligibility,
        recruitmentRounds: companyForm.recruitmentRounds,
      });
      setCompanyForm(BLANK_COMPANY);
      setNotice("Company profile saved.");
      await loadTab("companies");
    } catch (e) {
      setError(e.message || "Could not save company profile.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteCompany(company) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("admin/companies/" + company.id, "DELETE");
      setNotice("Company profile deleted.");
      await loadTab("companies");
    } catch (e) {
      setError(e.message || "Could not delete company.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="campus-header">
        <div className="wrap line">
          <strong><BrandLogo suffix="Admin" /></strong>
          <div className="campus-header-actions">
            {canOfficer && <button type="button" onClick={switchToOfficer}>Officer dashboard</button>}
            {canStudent && <button type="button" onClick={switchToStudent}>Student view</button>}
            <span className="muted">{user?.email}</span>
            <button type="button" onClick={logout}>Sign out</button>
          </div>
        </div>
      </header>

      <main className="wrap campus-page">
        <div className="line settings-title">
          <div>
            <h1>Admin dashboard</h1>
            <p className="muted">Manage institutions, memberships, official company profiles, and platform activity.</p>
          </div>
        </div>

        <nav className="campus-tabs" aria-label="Admin navigation">
          {TABS.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              className={tab === id ? "active" : ""}
              onClick={() => setTab(id)}
            >
              <Icon size={16} aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>

        <p className="campus-privacy">
          <ShieldCheck size={17} aria-hidden="true" />
          <span>Admin access manages roles, institutions, companies, and audit logs. Private student notes, applications, and documents are never exposed.</span>
        </p>

        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {loading && <p role="status">Loading...</p>}

        {!loading && tab === "overview" && overview && (
          <section className="campus-stats" aria-label="Platform overview counts">
            {[
              ["Users", overview.counts.totalUsers],
              ["Institutions", overview.counts.totalInstitutions],
              ["Active memberships", overview.counts.activeMemberships],
              ["Pending memberships", overview.counts.pendingMemberships],
              ["Revoked memberships", overview.counts.revokedMemberships],
              ["Companies", overview.counts.totalCompanies],
              ["Campus drives", overview.counts.totalDrives],
              ["Audit events", overview.counts.auditCount],
            ].map(([label, value]) => (
              <article key={label} className="profile-section">
                <span className="muted">{label}</span>
                <strong className="campus-stat-value">{value}</strong>
              </article>
            ))}
          </section>
        )}

        {!loading && tab === "institutions" && (
          <>
            <article className="profile-section">
              <h2>Add institution</h2>
              <form className="campus-inline-form" onSubmit={createInstitution}>
                <label>Name *<input required maxLength={120} value={instForm.name} onChange={(e) => setInstForm({ ...instForm, name: e.target.value })} /></label>
                <label>Email domain<input maxLength={120} placeholder="college.edu" value={instForm.domain} onChange={(e) => setInstForm({ ...instForm, domain: e.target.value })} /></label>
                <button className="primary" type="submit" disabled={busy}>{busy ? "Saving..." : "Create institution"}</button>
              </form>
            </article>
            <article className="profile-section">
              <h2>Institutions ({institutions.length})</h2>
              {!institutions.length ? (
                <p className="muted">No institutions added yet.</p>
              ) : (
                <ul className="campus-list">
                  {institutions.map((i) => (
                    <li key={i.id} className="campus-list-row">
                      <div>
                        <strong>{i.name}</strong>
                        <div className="muted">{i.slug}{i.domain ? " · " + i.domain : ""}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </>
        )}

        {!loading && tab === "memberships" && (
          <>
            <article className="profile-section">
              <h2>Assign or update membership</h2>
              <form onSubmit={assignMembership}>
                <fieldset disabled={busy}>
                  <div className="profile-grid">
                    <label>User email *<input type="email" required value={memForm.email} onChange={(e) => setMemForm({ ...memForm, email: e.target.value })} /></label>
                    <label>Role
                      <select value={memForm.role} onChange={(e) => setMemForm({ ...memForm, role: e.target.value })}>
                        <option value="student">Student</option>
                        <option value="officer">Placement officer</option>
                        <option value="admin">Admin</option>
                      </select>
                    </label>
                    <label>Status
                      <select value={memForm.status} onChange={(e) => setMemForm({ ...memForm, status: e.target.value })}>
                        <option value="active">Active</option>
                        <option value="pending">Pending</option>
                        <option value="revoked">Revoked</option>
                      </select>
                    </label>
                    <label>Institution {memForm.role === "admin" ? "(optional for platform admin)" : "*"}
                      <select
                        required={memForm.role !== "admin"}
                        value={memForm.institutionId}
                        onChange={(e) => setMemForm({ ...memForm, institutionId: e.target.value })}
                      >
                        <option value="">{memForm.role === "admin" ? "Platform-wide" : "Select institution"}</option>
                        {institutions.map((i) => (
                          <option key={i.id} value={i.id}>{i.name}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </fieldset>
                <button className="primary" type="submit" disabled={busy}>{busy ? "Saving..." : "Save membership"}</button>
              </form>
            </article>

            <article className="profile-section">
              <h2>Memberships ({memberships.length})</h2>
              {!memberships.length ? (
                <p className="muted">No memberships recorded yet.</p>
              ) : (
                <div className="campus-table-wrap">
                  <table className="campus-table">
                    <thead>
                      <tr>
                        <th>Email</th>
                        <th>Institution</th>
                        <th>Role</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {memberships.map((m) => (
                        <tr key={m.id}>
                          <td>{m.email}</td>
                          <td>{m.institutionName}</td>
                          <td><span className="campus-badge role">{m.role}</span></td>
                          <td><span className={"campus-badge " + m.status}>{m.status}</span></td>
                          <td>
                            <div className="campus-actions-row">
                              {m.status !== "active" && (
                                <button type="button" disabled={busy} onClick={() => patchMembership(m.id, { status: "active" })}>Activate</button>
                              )}
                              {m.status !== "revoked" && (
                                <button type="button" className="danger" disabled={busy} onClick={() => patchMembership(m.id, { status: "revoked" })}>Revoke</button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </article>
          </>
        )}

        {!loading && tab === "companies" && (
          <>
            <article className="profile-section">
              <h2>Add or update official company</h2>
              <form onSubmit={saveCompany}>
                <fieldset disabled={busy}>
                  <div className="profile-grid">
                    <label>Name *<input required maxLength={80} value={companyForm.name} onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })} /></label>
                    <label>Website<input type="url" placeholder="https://" value={companyForm.website} onChange={(e) => setCompanyForm({ ...companyForm, website: e.target.value })} /></label>
                    <label>Roles (comma-separated)<input value={companyForm.roles} onChange={(e) => setCompanyForm({ ...companyForm, roles: e.target.value })} /></label>
                    <label>Recruitment rounds (comma-separated)<input value={companyForm.recruitmentRounds} onChange={(e) => setCompanyForm({ ...companyForm, recruitmentRounds: e.target.value })} /></label>
                    <label>Eligibility<input maxLength={400} value={companyForm.eligibility} onChange={(e) => setCompanyForm({ ...companyForm, eligibility: e.target.value })} /></label>
                  </div>
                </fieldset>
                <button className="primary" type="submit" disabled={busy}>{busy ? "Saving..." : "Save company"}</button>
              </form>
            </article>

            <article className="profile-section">
              <h2>Official companies ({companies.length})</h2>
              {!companies.length ? (
                <p className="muted">No companies configured.</p>
              ) : (
                <ul className="campus-list">
                  {companies.map((c) => (
                    <li key={c.id} className="campus-list-row">
                      <div>
                        <strong>{c.name}</strong>
                        <div className="muted">{c.roles?.join(", ") || "No roles listed"}</div>
                      </div>
                      <button type="button" className="danger" disabled={busy} onClick={() => deleteCompany(c)}>Delete</button>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </>
        )}

        {!loading && tab === "auditLogs" && (
          <AuditLogsViewer request={request} />
        )}

        {!loading && tab === "activity" && (
          <article className="profile-section">
            <h2>Platform activity</h2>
            {!activity.length ? (
              <p className="muted">No activity recorded yet.</p>
            ) : (
              <ul className="campus-list">
                {activity.map((event) => (
                  <li key={event.id} className="campus-list-row">
                    <div>
                      <strong>{event.action}</strong>
                      <div className="muted">{event.actorEmail} ({event.actorRole}) · {event.targetType}</div>
                    </div>
                    <time className="muted">{new Date(event.createdAt).toLocaleString("en-IN")}</time>
                  </li>
                ))}
              </ul>
            )}
          </article>
        )}
      </main>
    </>
  );
}
