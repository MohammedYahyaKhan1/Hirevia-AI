import { loadBoard } from "./board.js";
import React, { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { stages, dates, priorities } from "../fields.js";
import { defaults, readSearch, searchParams, sortKeys, dueOptions } from "../search.js";

export function useSearch(request, today, enabled, selected, detailPage) {
  const [dashboard, setDashboard] = useState(null);
  const [board, setBoard] = useState(location.hash === "#board");
  const [filters, setFilters] = useState(() => readSearch(location.search));
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const params = searchParams(filters);
  const url = params.toString();
  params.set("today", today);
  const path = "applications?" + params;
  const section = board || url ? 0 : selected;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  function navigate(next, replace = false) {
    const query = searchParams(next).toString();
    if (query !== location.search.slice(1)) {
      history[replace ? "replaceState" : "pushState"](null, "", location.pathname + (query ? "?" + query : "") + location.hash);
    }
    setFilters(next);
  }
  function change(key, value) {
    navigate({ ...filters, page: "1", [key]: value }, ["q", "source", "tags"].includes(key));
  }
  useEffect(() => {
    let timer;
    let last = Date.now();
    const refresh = event => {
      if (event.detail?.startsWith("notifications/") && event.type === "shortlane:change" && event.detail.split("/").length > 2) return;
      if(event.type==="focus" && Date.now()-last < 15000) return;
      last = Date.now();
      clearTimeout(timer);
      timer = setTimeout(() => setRevision(n => n + 1), 120);
    };
    window.addEventListener("shortlane:change", refresh);
    window.addEventListener("shortlane:remote", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("shortlane:change", refresh);
      window.removeEventListener("shortlane:remote", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  function reload() {
    setRevision(n => n + 1);
  }

  useEffect(() => {
    function restore() {
      setBoard(location.hash === "#board");
      setFilters(readSearch(location.search));
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer;
    const params = new URLSearchParams({timeZone:zone,section,page:section ? detailPage : 1});
    request("applications/summary?" + params, "GET", undefined, undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setDashboard(data);
      const delay = data.refreshAt ? data.refreshAt - Date.now() + 250 : 60000;
      timer = setTimeout(reload, Math.max(1000, Math.min(delay, 2147483000)));
    }).catch(err => {
      if (!controller.signal.aborted) setDashboard({ error: err.message });
    });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [enabled, revision, today, section, detailPage, zone, request]);

  useEffect(() => {
    if (!enabled || (!url && !board)) return;
    const controller = new AbortController();
    let active = true;
    setError("");
    setResult(previous => board && previous?.boardPath === path ? previous : null);
    const timer = setTimeout(async () => {
      try {
        const response = board ? await loadBoard(p => request(p,"GET",undefined,undefined,controller.signal), path, () => active) : await request(path+"&compact=1","GET",undefined,undefined,controller.signal);
        if (!active) return;
        const last = Math.max(1, Math.ceil(response.total / response.limit));
        if (!board && response.page > last) {
          navigate({ ...filters, page: String(last) }, true);
          return;
        }
        setResult(board ? { ...response, boardPath: path } : response);
      } catch (e) {
        if (active) { setResult(null); setError(e.message); }
      }
    }, 200);
    return () => { active = false; controller.abort(); clearTimeout(timer); };
  }, [path, revision, board, enabled, request]);

  function switchView(next) {
    if (next === board) return;
    history.pushState(null, "", location.pathname + location.search + (next ? "#board" : ""));
    setResult(null);
    setBoard(next);
  }
  const all = dashboard?.items;
  const unfiltered = all && { items: all, total: dashboard.total, counts: { total: dashboard.total }, page:1, limit:dashboard.limit };
  return { path, board, switchView, filters, change, navigate, reload, dashboard,
    result: url || board ? result : unfiltered, error: dashboard?.error || (url || board ? error : ""), hasFilters: !!url };
}

export function SearchTools({ filters, change, reset }) {
  const field = name => ({ value: filters[name], onChange: event => change(name, event.target.value) });
  const options = entries => Object.entries(entries).map(([key, label]) =>
    <option key={key} value={key}>{label}</option>);
  return (
    <div className="search-tools">
      <div className="tools line">
        <label>
          <Search size={18} />
          <input type="search" aria-label="Search applications" placeholder="Search company or role"
            maxLength={160} {...field("q")} />
        </label>
        <select aria-label="Filter by stage" {...field("stage")}>
          <option value="">All stages</option>
          {stages.map(s => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="Follow-up status" {...field("due")}>
          <option value="">All follow-ups</option>{options(dueOptions)}
        </select>
        <button onClick={reset}>Reset all</button>
      </div>
      <div className="filter-grid">
        <label>Source<input placeholder="Any source" maxLength={100} {...field("source")} /></label>
        <label>Tags<input placeholder="All tags, comma-separated" maxLength={420} {...field("tags")} /></label>
        <label>Priority<select {...field("priority")}>
          <option value="">Any priority</option>
          {priorities.map(p => <option key={p}>{p}</option>)}
        </select></label>
        <label>Date field<select {...field("dateField")}>{options(dates)}</select></label>
        <label>From<input type="date" {...field("from")} /></label>
        <label>Through<input type="date" {...field("to")} /></label>
        <label>Sort by<select {...field("sort")}>{options(sortKeys)}</select></label>
        <label>Order<select {...field("order")}>
          <option value="desc">Descending</option><option value="asc">Ascending</option>
        </select></label>
      </div>
    </div>
  );
}

export function Pagination({ result, change }) {
  const { total, page, limit, items } = result;
  const pages = Math.ceil(total / limit);
  return (
    <aside className="line pagination">
      <span role="status">Showing {(page - 1) * limit + 1}-{(page - 1) * limit + items.length} of {total} applications</span>
      <nav className="line" aria-label="Application pages">
        <button disabled={page <= 1} onClick={() => change("page", String(page - 1))}>Previous</button>
        <span>Page {page} of {pages}</span>
        <button disabled={page >= pages} onClick={() => change("page", String(page + 1))}>Next</button>
      </nav>
    </aside>
  );
}
