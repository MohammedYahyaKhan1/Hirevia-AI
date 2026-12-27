import { GraduationCap, BookmarkCheck, Bookmark, Clock3 } from "lucide-react";
import { BrandLogo } from "./brand-logo.jsx";
import React, { useCallback, useEffect, useState } from "react";


const CodingPractice = React.lazy(() => import("./coding.jsx"));

function formatTimer(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export default function Prep({ request, close }) {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState("practice");
  const [topicFilter, setTopicFilter] = useState("");
  const [difficultyFilter, setDifficultyFilter] = useState("");
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);

  const [selectedOptions, setSelectedOptions] = useState({});
  const [practiceFeedback, setPracticeFeedback] = useState({});

  const [testTopics, setTestTopics] = useState([]);
  const [questionCount, setQuestionCount] = useState(5);
  const [durationMinutes, setDurationMinutes] = useState(10);
  const [activeAttempt, setActiveAttempt] = useState(null);
  const [remaining, setRemaining] = useState(0);
  const [viewingResult, setViewingResult] = useState(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (topicFilter) params.set("topic", topicFilter);
      if (difficultyFilter) params.set("difficulty", difficultyFilter);
      if (bookmarkedOnly) params.set("bookmarked", "1");
      const result = await request("prep" + (params.toString() ? "?" + params : ""));
      setData(result);
      if (result.activeAttempt) {
        setActiveAttempt(result.activeAttempt);
        setRemaining(result.activeAttempt.remainingSeconds);
      } else {
        setActiveAttempt(null);
      }
    } catch (e) {
      setError(e.message || "Unable to load preparation library.");
    } finally {
      setLoading(false);
    }
  }, [request, topicFilter, difficultyFilter, bookmarkedOnly]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!activeAttempt || activeAttempt.state !== "in_progress") return;
    const timer = setInterval(() => {
      const secs = Math.max(0, Math.ceil((new Date(activeAttempt.deadlineAt).getTime() - Date.now()) / 1000));
      setRemaining(secs);
      if (secs === 0) {
        clearInterval(timer);
        request(`prep/tests/${activeAttempt.id}`).then((updated) => {
          setActiveAttempt(null);
          setViewingResult(updated);
          load();
        }).catch(() => {});
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeAttempt, request, load]);

  async function toggleBookmark(q) {
    setError("");
    try {
      if (q.bookmarked) await request(`prep/questions/${q.id}/bookmark`, "DELETE");
      else await request(`prep/questions/${q.id}/bookmark`, "POST", {});
      await load();
    } catch (e) {
      setError(e.message);
    }
  }

  async function checkPractice(qId) {
    const idx = selectedOptions[qId];
    if (idx === undefined) return setError("Select an option before checking.");
    setError("");
    try {
      const res = await request(`prep/questions/${qId}/practice`, "POST", { selectedIndex: idx });
      setPracticeFeedback((prev) => ({ ...prev, [qId]: res }));
      await load();
    } catch (e) {
      setError(e.message);
    }
  }

  async function startTest(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setViewingResult(null);
    setBusy(true);
    try {
      const attempt = await request("prep/tests", "POST", {
        topics: testTopics,
        questionCount: Number(questionCount),
        durationMinutes: Number(durationMinutes),
      });
      setActiveAttempt(attempt);
      setRemaining(attempt.remainingSeconds);
      setTab("timed");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveAnswer(qId, selectedIndex) {
    if (!activeAttempt) return;
    setError("");
    try {
      const updated = await request(`prep/tests/${activeAttempt.id}/answers`, "PUT", { questionId: qId, selectedIndex });
      setActiveAttempt(updated);
    } catch (e) {
      setError(e.message);
      await load();
    }
  }

  async function submitTest() {
    if (!activeAttempt || busy) return;
    setError("");
    setBusy(true);
    try {
      const res = await request(`prep/tests/${activeAttempt.id}/submit`, "POST");
      setActiveAttempt(null);
      setViewingResult(res.attempt);
      setNotice(res.attempt.state === "timed_out" ? "Time expired — test auto-graded." : "Test submitted and graded.");
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleTestTopic(key) {
    setTestTopics((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  const topicLabel = (key) => data?.topics?.find((t) => t.key === key)?.label || key;

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><GraduationCap size={15} aria-hidden="true" /> Prep &amp; Tests</span>
        </div>
      </header>
      <main className="wrap settings prep-page">
        <div className="line settings-title">
          <div>
            <h1>Preparation library &amp; timed tests</h1>
            <p className="muted">
              Original placement practice across 10 core topics. Timed tests enforce deadlines and scoring on the server with hidden answer keys.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}

        <div className="view-switch" role="tablist" aria-label="Prep sections">
          <button type="button" role="tab" aria-selected={tab === "practice"} aria-pressed={tab === "practice"} onClick={() => setTab("practice")}>
            Practice library
          </button>
          <button type="button" role="tab" aria-selected={tab === "timed"} aria-pressed={tab === "timed"} onClick={() => setTab("timed")}>
            Timed test {activeAttempt ? "(active)" : ""}
          </button>
          <button type="button" role="tab" aria-selected={tab === "progress"} aria-pressed={tab === "progress"} onClick={() => setTab("progress")}>
            Progress &amp; history
          </button>
          <button type="button" role="tab" aria-selected={tab === "coding"} aria-pressed={tab === "coding"} onClick={() => setTab("coding")}>
            Coding practice
          </button>
        </div>

        {tab === "coding" ? (
          <React.Suspense fallback={<p role="status">Loading code editor...</p>}>
            <CodingPractice request={request} />
          </React.Suspense>
        ) : loading && !data ? (
          <p role="status">Loading preparation library...</p>
        ) : data && tab === "practice" ? (
          <article className="profile-section">
            <div className="profile-grid">
              <label>
                Topic
                <select value={topicFilter} onChange={(e) => setTopicFilter(e.target.value)}>
                  <option value="">All 10 topics</option>
                  {data.topics.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
              </label>
              <label>
                Difficulty
                <select value={difficultyFilter} onChange={(e) => setDifficultyFilter(e.target.value)}>
                  <option value="">Any difficulty</option>
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </label>
            </div>
            <label className="letter-consent-check">
              <input type="checkbox" checked={bookmarkedOnly} onChange={(e) => setBookmarkedOnly(e.target.checked)} />
              Bookmarked questions only
            </label>

            {data.questions.length === 0 ? (
              <p className="muted notif-empty">No matching questions found.</p>
            ) : (
              <ul className="jobs-list">
                {data.questions.map((q) => {
                  const fb = practiceFeedback[q.id] || (q.practiced ? {
                    correct: q.practiced.correct,
                    correctIndex: q.correctIndex,
                    explanation: q.explanation,
                  } : null);
                  const chosen = selectedOptions[q.id] ?? q.practiced?.selectedIndex;
                  return (
                    <li key={q.id} className="job-card">
                      <div className="line job-card-head">
                        <div className="doc-meta">
                          <span className="notif-cat">{topicLabel(q.topic)}</span>
                          <span className="pill-verified">{q.difficulty}</span>
                        </div>
                        <button type="button" onClick={() => toggleBookmark(q)}>
                          {q.bookmarked ? <><BookmarkCheck size={14} aria-hidden="true" /> Bookmarked</> : <><Bookmark size={14} aria-hidden="true" /> Bookmark</>}
                        </button>
                      </div>
                      <p><strong>{q.prompt}</strong></p>
                      <fieldset className="prep-options">
                        <legend className="sr-only">Options</legend>
                        {q.options.map((opt, idx) => (
                          <label key={idx}>
                            <input
                              type="radio"
                              name={`practice-${q.id}`}
                              checked={chosen === idx}
                              onChange={() => setSelectedOptions((prev) => ({ ...prev, [q.id]: idx }))}
                            />
                            {opt}
                          </label>
                        ))}
                      </fieldset>
                      <button type="button" className="primary" onClick={() => checkPractice(q.id)}>Check answer</button>
                      {fb && (
                        <div className={fb.correct ? "prep-correct" : "analyzer-warning"} style={{ marginTop: "10px" }}>
                          <strong>{fb.correct ? "Correct!" : `Incorrect — correct option: ${q.options[fb.correctIndex]}`}</strong>
                          <p style={{ margin: "4px 0 0" }}>{fb.explanation}</p>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </article>
        ) : data && tab === "timed" ? (
          activeAttempt ? (
            <article className="profile-section">
              <div className="line analyzer-result-head">
                <div>
                  <h2>Timed mock test in progress</h2>
                  <span className="muted">Progress saves automatically on the server. Answer keys remain hidden until submission.</span>
                </div>
                <span className="rec-score-pill"><Clock3 size={13} aria-hidden="true" /> {formatTimer(remaining)}</span>
              </div>
              <ol className="jobs-list">
                {activeAttempt.questions.map((q, qi) => (
                  <li key={q.id} className="job-card">
                    <div className="doc-meta">
                      <span className="notif-cat">{topicLabel(q.topic)}</span>
                      <span className="pill-verified">{q.difficulty}</span>
                    </div>
                    <p><strong>Q{qi + 1}. {q.prompt}</strong></p>
                    <fieldset className="prep-options timed-options">
                      <legend className="sr-only">Options for question {qi + 1}</legend>
                      {q.options.map((opt, idx) => (
                        <label className="mcq-option" key={idx}>
                          <input
                            type="radio"
                            name={`timed-${q.id}`}
                            checked={activeAttempt.answers[q.id] === idx}
                            onChange={() => saveAnswer(q.id, idx)}
                          />
                          <span className="option-text">{String.fromCharCode(65 + idx)}. {opt}</span>
                        </label>
                      ))}
                    </fieldset>
                  </li>
                ))}
              </ol>
              <button type="button" className="primary" disabled={busy} onClick={submitTest}>
                Submit test
              </button>
            </article>
          ) : viewingResult ? (
            <article className="profile-section">
              <div className="line analyzer-result-head">
                <div>
                  <h2>Result: {viewingResult.result.correct}/{viewingResult.result.total} ({viewingResult.result.accuracyPercent}%)</h2>
                  <span className="muted">Status: {viewingResult.state}</span>
                </div>
                <button type="button" onClick={() => setViewingResult(null)}>Start another test</button>
              </div>
              <div className="analytics-scroll">
                <table className="doc-stats-table">
                  <thead>
                    <tr><th scope="col">Topic</th><th scope="col">Score</th><th scope="col">Accuracy</th></tr>
                  </thead>
                  <tbody>
                    {viewingResult.result.byTopic.map((b) => (
                      <tr key={b.topic}>
                        <th scope="row">{topicLabel(b.topic)}</th>
                        <td>{b.correct}/{b.total}</td>
                        <td>{b.accuracyPercent}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="jobs-list">
                {viewingResult.questions.map((q) => {
                  const sel = viewingResult.answers[q.id];
                  const ok = sel === q.correctIndex;
                  return (
                    <li key={q.id} className="job-card">
                      <strong>{q.prompt}</strong>
                      <p className="muted">
                        Your answer: {sel !== undefined ? q.options[sel] : "Unanswered"} · Correct: {q.options[q.correctIndex]} ({ok ? "Correct" : "Incorrect"})
                      </p>
                      <p>{q.explanation}</p>
                    </li>
                  );
                })}
              </ul>
            </article>
          ) : (
            <article className="profile-section">
              <h2>Start a timed mock test</h2>
              <form onSubmit={startTest}>
                <fieldset className="skill-desc-select">
                  <legend>Topics (leave all unchecked for a mixed test)</legend>
                  <div className="checks prep-topic-grid">
                    {data.topics.map((t) => (
                      <label key={t.key}>
                        <input type="checkbox" checked={testTopics.includes(t.key)} onChange={() => toggleTestTopic(t.key)} />
                        {t.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="profile-grid">
                  <label>Questions<input type="number" min="1" max="20" value={questionCount} onChange={(e) => setQuestionCount(e.target.value)} /></label>
                  <label>Duration (minutes)<input type="number" min="1" max="120" value={durationMinutes} onChange={(e) => setDurationMinutes(e.target.value)} /></label>
                </div>
                <button type="submit" className="primary" disabled={busy}>Start timed test</button>
              </form>
            </article>
          )
        ) : data && (
          <article className="profile-section">
            <h2>Topic-wise progress</h2>
            <div className="analytics-scroll">
              <table className="doc-stats-table">
                <thead>
                  <tr>
                    <th scope="col">Topic</th>
                    <th scope="col">Practice</th>
                    <th scope="col">Timed tests</th>
                    <th scope="col">Overall accuracy</th>
                  </tr>
                </thead>
                <tbody>
                  {data.progress.map((row) => (
                    <tr key={row.topic}>
                      <th scope="row">{row.label}</th>
                      <td>{row.practiceCorrect}/{row.practiced}</td>
                      <td>{row.testCorrect}/{row.testQuestions}</td>
                      <td>{row.accuracyPercent !== null ? `${row.accuracyPercent}%` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3>Recent timed attempts</h3>
            {data.recentAttempts.length === 0 ? <p className="muted">No completed timed tests yet.</p> : (
              <ul className="jobs-list">
                {data.recentAttempts.map((a) => (
                  <li key={a.id} className="job-card line">
                    <div>
                      <strong>{a.result.correct}/{a.result.total} ({a.result.accuracyPercent}%)</strong>
                      <span className="muted"> — {a.state} · {new Date(a.startedAt).toLocaleString()}</span>
                    </div>
                    <button type="button" onClick={() => { setViewingResult(a); setTab("timed"); }}>View breakdown</button>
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
