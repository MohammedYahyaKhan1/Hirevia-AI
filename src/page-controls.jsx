import React from "react";

export function PageControls({meta, go, busy=false}) {
  if (!meta || (meta.pages <= 1 && meta.page <= 1)) return null;
  return <nav aria-label="Results" className="line pagination">
    <button type="button" disabled={busy || meta.page<=1} onClick={()=>go(meta.page-1)}>Previous</button>
    <span role="status">Page {meta.page} of {Math.max(meta.page,meta.pages)} ({meta.total} results)</span>
    <button type="button" disabled={busy || !meta.hasMore} onClick={()=>go(meta.page+1)}>Next</button>
  </nav>;
}
