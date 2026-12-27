import React from "react";

const SOURCE_LABEL = {
  verified: "Verified",
  self_reported: "Self-reported",
  missing: "Missing",
};

const STATUS_LABEL = {
  eligible: "Eligible",
  ineligible: "Ineligible",
  needs_verification: "Needs verification",
  not_required: "Not restricted",
};

export function EligibilityBadge({ status, label }) {
  return (
    <span className={"campus-badge elig-" + (status || "needs_verification")}>
      {label || STATUS_LABEL[status] || status}
    </span>
  );
}

export function EligibilityExplanation({ result, title = "Eligibility breakdown" }) {
  if (!result) return null;
  return (
    <div className="elig-panel" aria-live="polite">
      <div className="line">
        <strong>{title}</strong>
        <EligibilityBadge status={result.status} label={result.statusLabel} />
      </div>
      {result.ruleVersion > 0 && (
        <p className="muted">Evaluated against rule version v{result.ruleVersion}.</p>
      )}
      <div className="campus-table-wrap">
        <table className="campus-table elig-table">
          <thead>
            <tr>
              <th>Criterion</th>
              <th>Required</th>
              <th>Student value</th>
              <th>Data source</th>
              <th>Result</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {(result.criteria || []).map((c) => (
              <tr key={c.criterion}>
                <td><strong>{c.label}</strong></td>
                <td>{c.required}</td>
                <td>{c.value === null || c.value === undefined ? "—" : String(c.value)}</td>
                <td>
                  <span className={"campus-badge source-" + (c.source || "missing")}>
                    {SOURCE_LABEL[c.source] || c.source}
                  </span>
                </td>
                <td><EligibilityBadge status={c.status} /></td>
                <td>{c.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
