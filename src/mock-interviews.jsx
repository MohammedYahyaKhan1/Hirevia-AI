import { Trash2, MicOff, Mic, Play } from "lucide-react";
import { PageControls } from "./page-controls.jsx";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


const TYPE_LABELS = {
  technical: "Technical",
  hr: "HR",
  behavioural: "Behavioural",
  resume: "Resume-based",
  project: "Project-based",
};

const RUBRIC_LABELS = {
  accuracy: "Accuracy / correctness",
  clarity: "Clarity & structure",
  completeness: "Completeness",
  relevance: "Relevance",
  specificity: "Specificity & evidence",
  depth: "Role / technical depth",
};

const ACTIVE_KEY = "shortlane-active-mock-interview";

function speechApi() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function RubricGrid({ rubric }) {
  if (!rubric) return null;
  return (
    <div className="mock-rubric-grid">
      {Object.entries(RUBRIC_LABELS).map(([key, label]) => (
        <div key={key}>
          <span className="muted">{label}</span>
          <strong>{rubric[key] ?? "—"}/5</strong>
        </div>
      ))}
    </div>
  );
}

function FinalReport({ session, onBack, onDelete }) {
  const report = session.report || {};
  return (
    <article className="profile-section mock-report">
      <div className="line analyzer-result-head">
        <div>
          <h2>
            Final report: {session.company} — {session.role}
          </h2>
          <span className="muted">
            {TYPE_LABELS[session.interviewType] || session.interviewType} &middot; {session.difficulty} &middot;{" "}
            {report.answeredCount}/{report.totalQuestions} answered ({report.evaluatedCount} evaluated)
          </span>
        </div>
        <div className="notif-item-actions">
          <button type="button" onClick={onBack}>All sessions</button>
          <button type="button" className="danger" onClick={() => onDelete(session.id)}>
            <Trash2 size={15} aria-hidden="true" /> Delete
          </button>
        </div>
      </div>

      <div className="analyzer-breakdown">
        <div>
          <span className="muted">Overall rubric average</span>
          <strong>{report.overallAverage !== null ? `${report.overallAverage}/5` : "—"}</strong>
        </div>
        <div>
          <span className="muted">Score percentage</span>
          <strong>{report.overallPercent !== null ? `${report.overallPercent}%` : "—"}</strong>
        </div>
        <div>
          <span className="muted">Unevaluated (AI unavailable)</span>
          <strong>{report.unavailableCount || 0}</strong>
        </div>
      </div>

      {report.evaluatedCount > 0 && (
        <>
          <h3>Criterion averages</h3>
          <RubricGrid rubric={report.criteriaAverages} />
          <p className="muted">
            Strengths: {report.strengths.map((k) => RUBRIC_LABELS[k] || k).join(", ")}.{" "}
            Focus areas: {report.focusAreas.map((k) => RUBRIC_LABELS[k] || k).join(", ")}.
          </p>
        </>
      )}

      <h3>Question breakdown</h3>
      <ol className="mock-breakdown-list">
        {session.questions.map((q) => (
          <li key={q.index} className="mock-breakdown-item">
            <div className="line">
              <strong>Q{q.index + 1}: {q.prompt}</strong>
              {q.rubricScore !== null && (
                <span className="notif-cat">{q.rubricScore}/5</span>
              )}
            </div>
            {q.answer ? (
              <p className="mock-answer-text">
                <span className="muted">Your answer ({q.inputMode || "text"}): </span>
                {q.answer}
              </p>
            ) : (
              <p className="muted">Not answered.</p>
            )}
            {q.rubric && <RubricGrid rubric={q.rubric} />}
            {q.feedback && <p><strong>Feedback:</strong> {q.feedback}</p>}
            {q.improvements?.length > 0 && (
              <ul>
                {q.improvements.map((imp, idx) => <li key={idx}>{imp}</li>)}
              </ul>
            )}
            {q.sampleAnswer && (
              <details>
                <summary>View sample answer</summary>
                <p>{q.sampleAnswer}</p>
              </details>
            )}
            {q.aiError && <p role="alert" className="muted">{q.aiError}</p>}
          </li>
        ))}
      </ol>
    </article>
  );
}

function ActiveSession({ session, request, onSessionUpdated, onBack, onDelete }) {
  const currentQ = session.questions[session.currentIndex] || null;
  const [answer, setAnswer] = useState("");
  const [usedVoice, setUsedVoice] = useState(false);
  const [editedAfterVoice, setEditedAfterVoice] = useState(false);
  const [voiceConsent, setVoiceConsent] = useState(false);
  const [listening, setListening] = useState(false);
  const [micError, setMicError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [lastFeedback, setLastFeedback] = useState(null);
  const recognitionRef = useRef(null);
  const submissionKeyRef = useRef(crypto.randomUUID());

  useEffect(() => {
    setAnswer("");
    setUsedVoice(false);
    setEditedAfterVoice(false);
    setMicError("");
    submissionKeyRef.current = crypto.randomUUID();
    return () => {
      try { recognitionRef.current?.stop(); } catch {}
    };
  }, [session.id, session.currentIndex]);

  const supported = Boolean(speechApi());

  function startVoice() {
    setMicError("");
    const SpeechRec = speechApi();
    if (!SpeechRec) {
      setMicError("Speech recognition is not supported in this browser. Continue typing your answer below.");
      return;
    }
    try {
      const recognition = new SpeechRec();
      recognition.lang = "en-US";
      recognition.interimResults = true;
      recognition.continuous = true;
      recognition.onresult = (event) => {
        let transcript = "";
        for (let i = 0; i < event.results.length; i++) {
          transcript += event.results[i][0].transcript;
        }
        setAnswer(transcript.trim());
        setUsedVoice(true);
      };
      recognition.onerror = (event) => {
        setListening(false);
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          setMicError("Microphone permission denied. Enable microphone access in your browser settings or type your answer instead.");
        } else {
          setMicError("Speech recognition stopped or encountered an error. Your text fallback remains ready.");
        }
      };
      recognition.onend = () => setListening(false);
      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      setListening(false);
      setMicError("Could not start microphone capture. Type your answer directly below.");
    }
  }

  function stopVoice() {
    try { recognitionRef.current?.stop(); } catch {}
    setListening(false);
  }

  async function submitAnswer(event) {
    event.preventDefault();
    if (!currentQ || submitting) return;
    if (!answer.trim()) return setError("Enter or dictate your answer before submitting.");
    stopVoice();
    setError("");
    setSubmitting(true);
    const inputMode = usedVoice ? (editedAfterVoice ? "voice_edited" : "voice") : "text";
    try {
      const res = await request(
        `mock-interviews/${session.id}/questions/${currentQ.index}/answer`,
        "POST",
        { answer, inputMode, submissionKey: submissionKeyRef.current },
      );
      const answered = res.session.questions[currentQ.index];
      setLastFeedback(answered);
      onSessionUpdated(res.session);
    } catch (e) {
      setError(e.message || "Could not submit answer.");
    } finally {
      setSubmitting(false);
    }
  }

  async function finishEarly() {
    setError("");
    try {
      const updated = await request(`mock-interviews/${session.id}/complete`, "POST");
      onSessionUpdated(updated);
    } catch (e) {
      setError(e.message || "Could not complete session.");
    }
  }

  if (session.state === "completed" || !currentQ) {
    return <FinalReport session={session} onBack={onBack} onDelete={onDelete} />;
  }

  const pct = Math.round((session.currentIndex / session.questions.length) * 100);

  return (
    <article className="profile-section mock-active">
      <div className="line analyzer-result-head">
        <div>
          <h2>{session.company} — {session.role}</h2>
          <span className="muted">
            Question {session.currentIndex + 1} of {session.questions.length} &middot;{" "}
            {TYPE_LABELS[session.interviewType]} &middot; {session.difficulty}
          </span>
        </div>
        <div className="notif-item-actions">
          <button type="button" onClick={finishEarly}>Finish &amp; view report</button>
          <button type="button" onClick={onBack}>Back to history</button>
        </div>
      </div>
      <progress max={100} value={pct} aria-label="Session progress" />

      {lastFeedback && (
        <div className="mock-last-feedback">
          <div className="line">
            <strong>Previous answer feedback</strong>
            {lastFeedback.rubricScore !== null && (
              <span className="notif-cat">{lastFeedback.rubricScore}/5</span>
            )}
          </div>
          {lastFeedback.rubric && <RubricGrid rubric={lastFeedback.rubric} />}
          {lastFeedback.feedback && <p>{lastFeedback.feedback}</p>}
          {lastFeedback.followUpQuestion && (
            <p><strong>Suggested follow-up question:</strong> {lastFeedback.followUpQuestion}</p>
          )}
          {lastFeedback.aiError && <p role="alert" className="muted">{lastFeedback.aiError}</p>}
        </div>
      )}

      <div className="mock-question-box">
        <p className="mock-question-prompt">{currentQ.prompt}</p>
      </div>

      <div className="mock-voice-panel">
        <p className="muted">
          Optional voice answers use your browser&apos;s built-in Speech Recognition API. Your browser may send audio to its vendor speech service to produce text. Hirevia AI never uploads or stores raw audio. You can always edit the transcript or type directly.
        </p>
        {!supported ? (
          <p className="muted">Voice input is not supported in this browser — use the text editor below.</p>
        ) : (
          <>
            <label className="letter-consent-check">
              <input
                type="checkbox"
                checked={voiceConsent}
                onChange={(e) => {
                  setVoiceConsent(e.target.checked);
                  if (!e.target.checked) stopVoice();
                }}
              />
              I understand where browser speech recognition is processed and want to enable the microphone.
            </label>
            <div className="notif-actions-row">
              {listening ? (
                <button type="button" className="danger" onClick={stopVoice}>
                  <MicOff size={15} aria-hidden="true" /> Stop dictation
                </button>
              ) : (
                <button type="button" disabled={!voiceConsent || submitting} onClick={startVoice}>
                  <Mic size={15} aria-hidden="true" /> Start voice answer
                </button>
              )}
              {listening && <span role="status" className="muted">Listening...</span>}
            </div>
          </>
        )}
        {micError && <p role="alert" className="analyzer-warning">{micError}</p>}
      </div>

      <form onSubmit={submitAnswer}>
        <label className="letter-draft-label">
          Your answer (editable transcript or typed response)
          <textarea
            required
            rows={7}
            maxLength={5000}
            placeholder="Write or dictate your answer here..."
            value={answer}
            onChange={(e) => {
              setAnswer(e.target.value);
              if (usedVoice) setEditedAfterVoice(true);
            }}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={submitting}>
          {submitting
            ? "Evaluating answer..."
            : session.currentIndex + 1 === session.questions.length
              ? "Submit final answer"
              : "Submit & next question"}
        </button>
      </form>
    </article>
  );
}

export default function MockInterviews({ request, close }) {
  const [page,setPage] = useState(1);
  const [data, setData] = useState(null);
  const [active, setActive] = useState(null);
  const [interviewType, setInterviewType] = useState("technical");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [difficulty, setDifficulty] = useState("medium");
  const [experienceLevel, setExperienceLevel] = useState("early-career");
  const [questionCount, setQuestionCount] = useState(3);
  const [documentId, setDocumentId] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const [consentExternalAi, setConsentExternalAi] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const result = await request("mock-interviews?limit=10&page="+page);
      setData(result);
      // Mid-session recovery on page refresh
      const savedId = sessionStorage.getItem(ACTIVE_KEY);
      if (savedId) {
        const match = result.sessions.find((s) => s.id === savedId);
        if (match) setActive(match);
        else {
          try { setActive(await request("mock-interviews/"+savedId)); }
          catch(e) { if(e.status===404) sessionStorage.removeItem(ACTIVE_KEY); else throw e; }
        }
      }
    } catch (e) {
      setError(e.message || "Unable to load mock interviews.");
    } finally {
      setLoading(false);
    }
  }, [request, page]);

  useEffect(() => { load(); }, [load]);

  function openSession(session) {
    setActive(session);
    if (session) sessionStorage.setItem(ACTIVE_KEY, session.id);
    else sessionStorage.removeItem(ACTIVE_KEY);
  }

  async function startSession(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!consentExternalAi) return setError("Confirm consent to generate questions with the AI adapter.");
    setBusy(true);
    try {
      const created = await request("mock-interviews", "POST", {
        interviewType,
        company,
        role,
        difficulty,
        experienceLevel,
        questionCount: Number(questionCount),
        documentId,
        jobDescription,
        consentExternalAi: true,
      });
      setData((prev) => ({
        ...prev,
        sessions: [created, ...(prev?.sessions || [])],
      }));
      openSession(created);
    } catch (e) {
      setError(e.message || "Could not start mock interview session.");
    } finally {
      setBusy(false);
    }
  }

  function handleSessionUpdated(updated) {
    setActive(updated);
    setData((prev) => ({
      ...prev,
      sessions: (prev?.sessions || []).map((s) => (s.id === updated.id ? updated : s)),
    }));
  }

  async function deleteSession(id) {
    setError("");
    try {
      await request("mock-interviews/" + id, "DELETE");
      if (active?.id === id) openSession(null);
      setData((prev) => ({
        ...prev,
        sessions: (prev?.sessions || []).filter((s) => s.id !== id),
      }));
      setNotice("Mock interview session deleted.");
    } catch (e) {
      setError(e.message || "Could not delete session.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Mic size={15} aria-hidden="true" /> Mock Interviews</span>
        </div>
      </header>
      <main className="wrap settings mock-interviews-page">
        <div className="line settings-title">
          <div>
            <h1>AI mock interviews</h1>
            <p className="muted">
              Practice one question at a time with optional browser speech-to-text, editable transcripts, rubric feedback, and saved reports.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert">
            {error} {!data && <button type="button" onClick={load}>Retry</button>}
          </p>
        )}

        {loading && !data ? (
          <p role="status">Loading mock interviews...</p>
        ) : active ? (
          <ActiveSession
            session={active}
            request={request}
            onSessionUpdated={handleSessionUpdated}
            onBack={() => openSession(null)}
            onDelete={deleteSession}
          />
        ) : data && (
          <>
            <article className="profile-section">
              <div className="line analyzer-quota-row">
                <h2>Start a new practice session</h2>
                <span className="muted">
                  Sessions today: {data.quota.used}/{data.quota.limit} ({data.provider.name})
                      {data.provider.model ? ` · ${data.provider.model}` : ""}
                </span>
              </div>
                  {!data.provider.configured && (
                    <p role="status" className="analyzer-warning">AI service is not configured. Add AI_API_KEY to the server environment to start real mock interviews.</p>
                  )}
                  {data.provider.name === "Demo mode (simulated)" && (
                    <p role="status" className="analyzer-warning">Demo mode is enabled. Questions and evaluations are simulated.</p>
                  )}
              <form onSubmit={startSession}>
                <div className="profile-grid">
                  <label>
                    Interview type
                    <select value={interviewType} onChange={(e) => setInterviewType(e.target.value)}>
                      {Object.entries(TYPE_LABELS).map(([key, label]) => (
                        <option key={key} value={key}>{label}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Company *
                    <input required maxLength={80} value={company} onChange={(e) => setCompany(e.target.value)} />
                  </label>
                  <label>
                    Role *
                    <input required maxLength={100} value={role} onChange={(e) => setRole(e.target.value)} />
                  </label>
                  <label>
                    Difficulty
                    <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
                      <option value="easy">Easy</option>
                      <option value="medium">Medium</option>
                      <option value="hard">Hard</option>
                    </select>
                  </label>
                  <label>
                    Experience level
                    <select value={experienceLevel} onChange={(e) => setExperienceLevel(e.target.value)}>
                      <option value="entry">Entry</option>
                      <option value="early-career">Early career</option>
                      <option value="mid">Mid-level</option>
                      <option value="senior">Senior</option>
                    </select>
                  </label>
                  <label>
                    Questions (1–10)
                    <input
                      type="number"
                      min="1"
                      max="10"
                      value={questionCount}
                      onChange={(e) => setQuestionCount(e.target.value)}
                    />
                  </label>
                  <label>
                    Resume version (optional)
                    <select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
                      <option value="">None</option>
                      {data.resumes.map((r) => (
                        <option key={r.id} value={r.id}>{r.label} v{r.version}{r.isExtractable ? "" : " (text extraction unavailable)"}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="skill-adhoc-label">
                  Job description (optional)
                  <textarea
                    rows={4}
                    maxLength={10000}
                    placeholder="Paste job details to tailor questions..."
                    value={jobDescription}
                    onChange={(e) => setJobDescription(e.target.value)}
                  />
                </label>
                <label className="letter-consent-check">
                  <input
                    type="checkbox"
                    checked={consentExternalAi}
                    onChange={(e) => setConsentExternalAi(e.target.checked)}
                  />
                  I consent to sending my role, job description, selected resume data and written answers to {data.provider.name} to generate questions and evaluations.
                </label>
                <button type="submit" className="primary" disabled={busy || !consentExternalAi || !data.provider.configured}>
                  <Play size={15} aria-hidden="true" />
                  {busy ? "Creating session..." : "Start session"}
                </button>
              </form>
            </article>

            <article className="profile-section">
              <h2>Session history</h2>
              <PageControls meta={data.pagination} go={setPage} busy={loading || busy} />
              {data.sessions.length === 0 ? (
                <p className="muted notif-empty">No mock interview sessions yet.</p>
              ) : (
                <ul className="doc-list">
                  {data.sessions.map((s) => (
                    <li key={s.id} className="doc-item line">
                      <div className="doc-item-main">
                        <div className="doc-meta">
                          <span className="notif-cat">{TYPE_LABELS[s.interviewType]}</span>
                          <span className={s.state === "completed" ? "pill-match" : "pill-verified"}>
                            {s.state === "completed" ? "Completed" : `In progress (${s.report.answeredCount}/${s.questionCount})`}
                          </span>
                          {s.report.overallAverage !== null && (
                            <span className="muted">{s.report.overallAverage}/5 ({s.report.overallPercent}%)</span>
                          )}
                        </div>
                        <strong>{s.company} — {s.role}</strong>
                        <span className="muted">
                          {s.difficulty} &middot; Updated {new Date(s.updatedAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="notif-item-actions">
                        <button type="button" onClick={() => openSession(s)}>
                          {s.state === "completed" ? "View report" : "Resume"}
                        </button>
                        <button type="button" className="danger" onClick={() => deleteSession(s.id)}>
                          <Trash2 size={15} aria-hidden="true" /> Delete
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </>
        )}
      </main>
    </>
  );
}
