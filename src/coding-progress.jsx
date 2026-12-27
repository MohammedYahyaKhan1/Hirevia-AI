import React, { useEffect, useState } from "react";
import { Code2 } from "lucide-react";

export default function CodingProgressCard({ request, onOpen }) {
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    request("coding/progress")
      .then((data) => { if (active) setProgress(data); })
      .catch(() => { if (active) setError("Coding progress is currently unavailable."); });
    return () => { active = false; };
  }, [request]);

  return (
    <article className="coding-dashboard-card">
      <div className="coding-dashboard-heading">
        <span><Code2 size={18} aria-hidden="true" /> Coding practice</span>
        <button type="button" onClick={onOpen}>Open practice</button>
      </div>
      {error ? <p className="muted" role="status">{error}</p> : !progress ? (
        <p className="muted" role="status">Loading coding progress...</p>
      ) : (
        <div className="coding-dashboard-stats">
          <div><strong>{progress.solvedCount}</strong><span>Solved</span></div>
          <div><strong>{progress.attemptedCount}</strong><span>Attempted</span></div>
          <div><strong>{progress.acceptanceRate}%</strong><span>Acceptance</span></div>
          <div><strong>{progress.totalSubmissions}</strong><span>Submissions</span></div>
        </div>
      )}
      <p className="muted">Progress is calculated from your real, persisted submissions.</p>
    </article>
  );
}
