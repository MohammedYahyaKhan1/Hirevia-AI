import { PageControls } from "./page-controls.jsx";
import React, { useCallback, useEffect, useState } from "react";
const CodeEditor = React.lazy(() => import("./code-editor.jsx"));
import { Copy, Maximize2, Minimize2, Play, RotateCcw, Send } from "lucide-react";

const LANGUAGE_LABELS = {
  javascript: "JavaScript",
  python: "Python",
  java: "Java",
  cpp: "C++",
};



const EMPTY_PROBLEM = {
  id: "",
  title: "",
  difficulty: "easy",
  category: "Arrays",
  description: "",
  constraints: [],
  examples: [],
  starterCode: { javascript: "", python: "", java: "", cpp: "" },
  sampleTests: [],
  hiddenTests: [],
};

function localCode(problemId, language) {
  try {
    return sessionStorage.getItem(`shortlane:code:${problemId}:${language}`);
  } catch {
    return null;
  }
}

function displayMemory(bytes) {
  if (bytes === null || bytes === undefined) return null;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function isAccepted(verdict) {
  return verdict === "Accepted";
}

export default function CodingPractice({ request }) {
  const [data, setData] = useState(null);
  const [problemId, setProblemId] = useState("");
  const [language, setLanguage] = useState("javascript");
  const [code, setCode] = useState("");
  const [customInput, setCustomInput] = useState("");
  const [result, setResult] = useState(null);
  const [filters, setFilters] = useState({ difficulty: "", category: "", status: "" });
  const [theme, setTheme] = useState("dark");
  const [fullscreen, setFullscreen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [adminProblems, setAdminProblems] = useState([]);
  const [adminDraft, setAdminDraft] = useState(JSON.stringify(EMPTY_PROBLEM, null, 2));
  const [adminEditId, setAdminEditId] = useState("");
  const [adminError, setAdminError] = useState("");

  const selection=React.useRef({});
  selection.current={problemId,language};
  async function historyPage(page) {
    setBusy(true);
    try {
      const {items,pagination}=await request("coding/submissions?compact=1&limit=10&page="+page);
      setData(prev=>({...prev,submissions:items,pagination}));
    } catch(e) { setError(e.message); }
    finally { setBusy(false); }
  }
  const problem = data?.problems?.find((item) => item.id === problemId) || null;
  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const params = new URLSearchParams({historyLimit:10,compact:1});
      Object.entries(filters).forEach(([key, value]) => {
        if (value) params.set(key, value);
      });
      const response = await request(`coding${params.size ? `?${params}` : ""}`);
      const {problemId,language}=selection.current;
      setData(response);
      if (!response.problems?.some((item) => item.id === problemId)) {
        const next = response.problems?.[0];
        setProblemId(next?.id || "");
        setCode(next ? localCode(next.id, language) ?? next.starterCode[language] ?? "" : "");
        setResult(null);
      }
      if (response.isAdmin) {
        const admin = await request("coding/admin/problems");
        setAdminProblems(admin.items || []);
      }
    } catch (e) {
      setError(e.message || "Unable to load coding practice.");
    } finally {
      setLoading(false);
    }
  }, [request, filters]);

  useEffect(() => { load(); }, [load]);

  function chooseProblem(nextId) {
    setProblemId(nextId);
    setResult(null);
    const next = data?.problems?.find((item) => item.id === nextId);
    if (next) setCode(localCode(next.id, language) ?? next.starterCode[language] ?? "");
  }

  function chooseLanguage(nextLanguage) {
    setLanguage(nextLanguage);
    setResult(null);
    if (problem) setCode(localCode(problem.id, nextLanguage) ?? problem.starterCode[nextLanguage] ?? "");
  }

  function changeCode(value) {
    if (value.length > 10000) {
      setError("Code is limited to 10,000 characters.");
      return;
    }
    setError("");
    setCode(value);
    if (problem) {
      try {
        sessionStorage.setItem(`shortlane:code:${problem.id}:${language}`, value);
      } catch {
        setNotice("Code remains in the editor but could not be saved for page changes in this browser.");
      }
    }
  }

  async function execute(action) {
    if (!problem || busy || !data?.runner?.configured) return;
    setError("");
    setNotice("");
    setBusy(true);
    setResult(null);
    try {
      const body = { problemId: problem.id, language, code };
      if (action === "run") body.input = customInput;
      const response = await request(`coding/${action}`, "POST", body);
      setResult({ ...response, mode: action });
      if (action === "submit" || action === "samples") await load();
    } catch (e) {
      setError(e.message || "The isolated execution service failed.");
    } finally {
      setBusy(false);
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setNotice("Code copied.");
    } catch {
      setError("Clipboard access was denied. Select and copy the code manually.");
    }
  }

  function resetCode() {
    if (!problem) return;
    const starter = problem.starterCode[language] || "";
    changeCode(starter);
    setNotice("Code reset to the language starter.");
  }

  function editAdminProblem(id) {
    const existing = adminProblems.find((item) => item.id === id);
    setAdminEditId(existing?.id || "");
    setAdminDraft(JSON.stringify(existing || EMPTY_PROBLEM, null, 2));
    setAdminError("");
  }

  async function saveAdminProblem(event) {
    event.preventDefault();
    setAdminError("");
    try {
      const body = JSON.parse(adminDraft);
      await request(
        `coding/admin/problems${adminEditId ? `/${adminEditId}` : ""}`,
        adminEditId ? "PUT" : "POST",
        body,
      );
      setAdminDraft(JSON.stringify(EMPTY_PROBLEM, null, 2));
      setAdminEditId("");
      await load();
      setNotice("Problem saved.");
    } catch (e) {
      setAdminError(e instanceof SyntaxError ? "Problem data must be valid JSON." : e.message);
    }
  }

  async function deleteAdminProblem() {
    if (!adminEditId || !window.confirm(`Delete problem "${adminEditId}"?`)) return;
    setAdminError("");
    try {
      await request(`coding/admin/problems/${adminEditId}`, "DELETE");
      setAdminDraft(JSON.stringify(EMPTY_PROBLEM, null, 2));
      setAdminEditId("");
      await load();
      setNotice("Problem deleted.");
    } catch (e) {
      setAdminError(e.message);
    }
  }

  if (loading && !data) return <p role="status">Loading coding practice...</p>;
  if (!data) return <p role="alert">{error || "Unable to load coding problems."}</p>;

  return (
    <div className="coding-wrap">
      {!data.runner.configured && (
        <p role="alert" className="analyzer-warning">
          {data.runner.warning || "The code execution service is not configured. Run and submit are disabled."}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <article className="profile-section">
        <div className="coding-filters">
          <label>
            Difficulty
            <select value={filters.difficulty} onChange={(event) => setFilters({ ...filters, difficulty: event.target.value })}>
              <option value="">All difficulties</option>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </label>
          <label>
            Category
            <select value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value })}>
              <option value="">All categories</option>
              {data.categories.map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
          </label>
          <label>
            Completion
            <select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
              <option value="">All problems</option>
              <option value="unsolved">Unsolved</option>
              <option value="attempted">Attempted</option>
              <option value="solved">Solved</option>
            </select>
          </label>
        </div>

        <div className="profile-grid">
          <label>
            Problem
            <select value={problemId} onChange={(event) => chooseProblem(event.target.value)}>
              {data.problems.map((item) => (
                <option key={item.id} value={item.id}>{item.title} ({item.difficulty})</option>
              ))}
            </select>
          </label>
          <label>
            Language
            <select value={language} onChange={(event) => chooseLanguage(event.target.value)}>
              {data.languages.map((item) => <option key={item} value={item}>{LANGUAGE_LABELS[item]}</option>)}
            </select>
          </label>
        </div>

        {problem && (
          <div className="coding-problem">
            <div className="line">
              <h2>{problem.title}</h2>
              <span className="notif-cat">{problem.category}</span>
              <span className={problem.status === "solved" ? "pill-match" : "pill-miss"}>{problem.status}</span>
            </div>
            <p>{problem.description}</p>
            <h3>Examples</h3>
            <ul>
              {problem.examples.map((example, index) => (
                <li key={index}><pre><code>Input: {example.input}{"\n"}Output: {example.output}</code></pre></li>
              ))}
            </ul>
            <p className="muted">
              Constraints: {problem.constraints.join(" · ")} · {problem.sampleTests.length} public and {problem.hiddenTestCount} hidden tests.
            </p>
          </div>
        )}

        <section className={`coding-editor-shell${fullscreen ? " coding-editor-fullscreen" : ""}`}>
          <div className="coding-editor-toolbar">
            <strong>Editor · {LANGUAGE_LABELS[language]}</strong>
            <div>
              <label>
                Theme
                <select aria-label="Editor theme" value={theme} onChange={(event) => setTheme(event.target.value)}>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </label>
              <button type="button" onClick={resetCode}><RotateCcw size={15} /> Reset</button>
              <button type="button" onClick={copyCode}><Copy size={15} /> Copy</button>
              <button type="button" aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={() => setFullscreen(!fullscreen)}>
                {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            </div>
          </div>
          <React.Suspense fallback={<p role="status">Loading code editor...</p>}><CodeEditor language={language}
            value={code}
            height={fullscreen ? "calc(100vh - 86px)" : "380px"}
            theme={theme}
            onChange={changeCode}
            basicSetup={{ lineNumbers: true, foldGutter: true, tabSize: 2, indentOnInput: true, highlightActiveLine: true }}
            maxHeight={fullscreen ? "calc(100vh - 86px)" : "600px"}
          /></React.Suspense>
        </section>

        <label className="coding-input-label">
          Custom standard input
          <textarea
            rows={3}
            maxLength={5000}
            value={customInput}
            onChange={(event) => setCustomInput(event.target.value)}
            placeholder="Enter the exact stdin for Run Code."
          />
        </label>

        <div className="notif-actions-row">
          <button type="button" disabled={busy || !data.runner.configured} onClick={() => execute("run")}>
            <Play size={15} aria-hidden="true" /> Run Code
          </button>
          <button type="button" disabled={busy || !data.runner.configured} onClick={() => execute("samples")}>
            <Play size={15} aria-hidden="true" /> Run Samples
          </button>
          <button type="button" className="primary" disabled={busy || !data.runner.configured} onClick={() => execute("submit")}>
            <Send size={15} aria-hidden="true" /> Submit Solution
          </button>
          {busy && <span role="status">Waiting for isolated execution...</span>}
        </div>
      </article>

      {result && (
        <article className="profile-section">
          <div className="line">
            <h3>
              {result.mode === "run" ? "Run result" : "Verdict"}:{" "}
              <span className={isAccepted(result.verdict) || result.verdict === "Executed" ? "pill-match" : "pill-miss"}>
                {result.verdict}
              </span>
            </h3>
            <span className="muted">
              {result.mode !== "run" && `${result.passedCount}/${result.totalCount} passed · `}
              {result.runtimeMs !== null && result.runtimeMs !== undefined ? `${result.runtimeMs.toFixed(2)} ms` : "Time unavailable"}
              {displayMemory(result.memoryBytes) ? ` · ${displayMemory(result.memoryBytes)}` : ""}
              {` · ${result.runnerName}`}
            </span>
          </div>
          {result.error && <pre role="alert" className="coding-run-error">{result.error}</pre>}
          {(result.results || []).map((test) => (
            <div key={test.index} className="coding-test-result">
              <div className="line">
                <strong>{result.mode === "run" ? "Custom input" : test.hidden ? `Hidden test #${test.index + 1}` : `Public test #${test.index + 1}`}</strong>
                <span className={test.passed || test.status === "Executed" ? "pill-match" : "pill-miss"}>{test.status}</span>
              </div>
              {!test.hidden && result.mode !== "run" && (
                <div className="coding-output-grid">
                  <pre><strong>Input</strong>{"\n"}{test.input}</pre>
                  <pre><strong>Expected</strong>{"\n"}{test.expected}</pre>
                  <pre><strong>Actual{test.actualTruncated ? " (truncated)" : ""}</strong>{"\n"}{test.actual ?? "(no output)"}</pre>
                </div>
              )}
              {result.mode === "run" && <pre><strong>Standard output{test.actualTruncated ? " (truncated)" : ""}</strong>{"\n"}{test.actual ?? "(no output)"}</pre>}
            </div>
          ))}
        </article>
      )}

      <article className="profile-section">
        <h2>Your coding progress</h2>
        <div className="coding-progress-grid">
          <div><strong>{data.progress.solvedCount}</strong><span>Solved problems</span></div>
          <div><strong>{data.progress.attemptedCount}</strong><span>Attempted problems</span></div>
          <div><strong>{data.progress.acceptanceRate}%</strong><span>Submission acceptance</span></div>
          <div><strong>{data.progress.totalSubmissions}</strong><span>Real submissions</span></div>
        </div>
        <p className="muted">
          Language usage: {Object.entries(data.progress.languageUsage).map(([key, count]) => `${LANGUAGE_LABELS[key] || key} ${count}`).join(" · ") || "No submissions"}
        </p>
        <div className="coding-activity">
          {Object.entries(data.progress.activity).slice(0, 30).map(([date, count]) => (
            <span key={date} title={`${date}: ${count} submission(s)`}>{date.slice(5)} · {count}</span>
          ))}
        </div>
      </article>

      <article className="profile-section">
        <h2>Submission history</h2>
        <PageControls meta={data.pagination} go={historyPage} busy={busy || loading}/>
        {!data.submissions?.length ? (
          <p className="muted">No submissions yet.</p>
        ) : (
          <ul className="jobs-list">
            {data.submissions.map((submission) => (
              <li key={submission.id} className="job-card line">
                <div>
                  <strong>{submission.problemId}</strong> <span className="notif-cat">{LANGUAGE_LABELS[submission.language]}</span>{" "}
                  <span className={isAccepted(submission.verdict) ? "pill-match" : "pill-miss"}>{submission.verdict}</span>
                  <div className="muted">
                    {submission.passedCount}/{submission.totalCount} passed
                    {submission.runtimeMs !== null ? ` · ${submission.runtimeMs.toFixed(2)} ms` : ""}
                    {displayMemory(submission.memoryBytes) ? ` · ${displayMemory(submission.memoryBytes)}` : ""}
                    {` · ${new Date(submission.createdAt).toLocaleString()}`}
                  </div>
                </div>
                <button type="button" disabled={busy} onClick={async () => {
                  setBusy(true);
                  try {
                    const detail=await request("coding/submissions/"+submission.id);
                    setProblemId(detail.problemId);
                    setLanguage(detail.language);
                    setCode(detail.code);
                    setResult({ ...detail, mode: "submit" });
                  } catch(e) { setError(e.message); }
                  finally { setBusy(false); }
                }}>Load</button>
              </li>
            ))}
          </ul>
        )}
      </article>

      {data.isAdmin && (
        <article className="profile-section">
          <h2>Problem management · Administrator</h2>
          {adminError && <p role="alert">{adminError}</p>}
          <label>
            Edit existing problem
            <select value={adminEditId} onChange={(event) => editAdminProblem(event.target.value)}>
              <option value="">Create a new problem</option>
              {adminProblems.map((item) => <option key={item.id} value={item.id}>{item.title} ({item.id})</option>)}
            </select>
          </label>
          <form onSubmit={saveAdminProblem}>
            <label>
              Problem definition (JSON; includes private hidden tests)
              <textarea className="coding-admin-json" rows={18} value={adminDraft} onChange={(event) => setAdminDraft(event.target.value)} spellCheck={false} />
            </label>
            <div className="notif-actions-row">
              <button className="primary" type="submit">{adminEditId ? "Save problem" : "Create problem"}</button>
              {adminEditId && <button type="button" onClick={deleteAdminProblem}>Delete problem</button>}
              <button type="button" onClick={() => editAdminProblem("")}>New problem</button>
            </div>
            <p className="muted">
              Categories: {data.categories.join(", ")}. Supply starter code for all four languages and keep hidden tests private.
            </p>
          </form>
        </article>
      )}
    </div>
  );
}
