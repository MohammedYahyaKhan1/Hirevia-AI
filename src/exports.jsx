import React, { useState } from "react";

export function Exports({ request, path, count }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [salary, setSalary] = useState(false);
  const [kind, query] = path.split("?");
  async function download(format) {
    setBusy(format);
    setError("");
    try {
      const params = new URLSearchParams(query);
      if (salary && format === "xlsx") params.set("salary", "1");
      const blob = await request("exports/" + kind + "/" + format + "?" + params);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "hirevia-ai-" + kind + "." + format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) { setError(e.message || "Export failed. Try again."); }
    finally { setBusy(""); }
  }
  return <div className="exports" role="group" aria-label={"Export " + kind}>
    <span className="muted">All {count} matches &middot; Notes excluded</span>
    <button disabled={!count || !!busy} onClick={() => download("pdf")}>Export PDF</button>
    <button disabled={!count || !!busy} onClick={() => download("xlsx")}>Export Excel</button>
    <label><input type="checkbox" checked={salary} disabled={!!busy}
      onChange={e => setSalary(e.target.checked)} /> Include my salary targets in Excel</label>
    {busy && <span role="status">Preparing {busy.toUpperCase()}...</span>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
