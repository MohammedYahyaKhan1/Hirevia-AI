import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";

const GROUP_LABELS = {
  applications: "Applications",
  companies: "Companies",
  jobs: "Jobs",
  interviews: "Interviews",
  drives: "Campus drives",
  documents: "Documents",
};

const TYPE_OPTIONS = [["all", "All"], ...Object.entries(GROUP_LABELS)];

export function GlobalSearch({ onNavigate }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [type, setType] = useState("all");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const abortRef = useRef(null);
  const seqRef = useRef(0);

  const flatItems = useMemo(() => {
    const out = [];
    for (const [groupKey, group] of Object.entries(result?.groups || {})) {
      for (const item of group?.items || []) {
        out.push({ ...item, groupKey });
      }
    }
    return out;
  }, [result]);

  const anyMore = useMemo(
    () => Object.values(result?.groups || {}).some((g) => g?.hasMore),
    [result],
  );

  const runSearch = useCallback(async (q, activeType, activePage) => {
    const trimmed = q.trim();
    if (!trimmed) {
      abortRef.current?.abort();
      setResult(null);
      setLoading(false);
      setError("");
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqSeq = ++seqRef.current;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({
      q: trimmed,
      type: activeType,
      page: String(activePage),
      limit: activeType === "all" ? "5" : "10",
    });
    try {
      const res = await fetch("/api/search?" + params.toString(), {
        signal: controller.signal,
        headers: { "X-Shortlane": "1" },
      });
      const body = await res.json();
      // Ignore stale responses arriving out of order!
      if (reqSeq !== seqRef.current) return;
      if (!res.ok) {
        setError(body.error || "Search failed.");
        setResult(null);
      } else {
        setResult(body);
        setActiveIndex(0);
      }
    } catch (err) {
      if (err.name === "AbortError" || reqSeq !== seqRef.current) return;
      setError("Unable to search right now. Try again.");
    } finally {
      if (reqSeq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      abortRef.current?.abort();
      if (dialog.open) dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      runSearch(query, type, page);
    }, 200);
    return () => clearTimeout(timer);
  }, [open, query, type, page, runSearch]);

  function choose(item) {
    if (!item) return;
    setOpen(false);
    onNavigate?.(item.view, item);
  }

  function handleDialogKey(event) {
    if (event.key === "ArrowDown" && flatItems.length) {
      event.preventDefault();
      setActiveIndex((i) => (i + 1) % flatItems.length);
    } else if (event.key === "ArrowUp" && flatItems.length) {
      event.preventDefault();
      setActiveIndex((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (event.key === "Enter" && flatItems[activeIndex]) {
      event.preventDefault();
      choose(flatItems[activeIndex]);
    }
  }

  return (
    <>
      <button
        type="button"
        className="global-search-trigger"
        aria-label="Open global search (Ctrl+K)"
        onClick={() => setOpen(true)}
      >
        <Search size={16} aria-hidden="true" />
        <span>Search</span>
        <kbd className="global-search-kbd">Ctrl K</kbd>
      </button>

      <dialog
        ref={dialogRef}
        className="global-search-dialog"
        aria-label="Global search"
        onCancel={(e) => {
          e.preventDefault();
          setOpen(false);
        }}
        onKeyDown={handleDialogKey}
      >
        <div className="global-search-bar">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            aria-label="Search applications, companies, jobs, interviews, drives, and documents"
            placeholder="Search applications, companies, jobs, drives, documents..."
            maxLength={120}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
          />
          <button type="button" aria-label="Close search" onClick={() => setOpen(false)}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="global-search-types" role="group" aria-label="Filter search category">
          {TYPE_OPTIONS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={type === key}
              className={type === key ? "active" : ""}
              onClick={() => {
                setType(key);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="global-search-body">
          {loading && <p role="status" className="muted">Searching...</p>}
          {error && (
            <div role="alert">
              <p>{error}</p>
              <button type="button" onClick={() => runSearch(query, type, page)}>Retry</button>
            </div>
          )}
          {!loading && !error && !query.trim() && (
            <p className="muted">Start typing to search across your accessible modules. Use ↑ ↓ and Enter to navigate.</p>
          )}
          {!loading && !error && query.trim() && result && result.total === 0 && (
            <p role="status" className="muted">No matches found for &ldquo;{result.query}&rdquo;.</p>
          )}
          {!loading && !error && result && result.total > 0 && (
            <div>
              {Object.entries(result.groups).map(([groupKey, group]) => {
                if (!group?.items?.length) return null;
                return (
                  <section key={groupKey} className="global-search-group">
                    <h3>{GROUP_LABELS[groupKey] || groupKey} ({group.total})</h3>
                    <ul>
                      {group.items.map((item) => {
                        const idx = flatItems.findIndex((f) => f.groupKey === groupKey && f.id === item.id);
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              className={"global-search-item" + (idx === activeIndex ? " active" : "")}
                              onMouseEnter={() => setActiveIndex(idx)}
                              onClick={() => choose(item)}
                            >
                              <strong>{item.title}</strong>
                              <span className="muted">{item.subtitle}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
              <div className="global-search-pager">
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
                <span className="muted">Page {page}</span>
                <button type="button" disabled={!anyMore} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            </div>
          )}
        </div>
      </dialog>
    </>
  );
}
