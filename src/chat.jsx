import React, { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { MessageSquare, Send, Flag, RefreshCw } from "lucide-react";

function mergeMessages(existing, incoming) {
  const map = new Map();
  for (const m of existing) map.set(m.id, m);
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}

export default function DriveChat({ request, isOfficer = false, drives = [], initialConversationId = null }) {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(initialConversationId);
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [draft, setDraft] = useState("");
  const [newDriveId, setNewDriveId] = useState(drives[0]?.id || "");
  const [newEmails, setNewEmails] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [connected, setConnected] = useState(false);
  const [reportingId, setReportingId] = useState(null);
  const [reportReason, setReportReason] = useState("");
  const socketRef = useRef(null);
  const activeIdRef = useRef(activeId);
  const lastSeqRef = useRef(0);
  activeIdRef.current = activeId;

  const loadConversations = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await request("chat/conversations");
      setConversations(data.items || []);
      if (!activeIdRef.current && data.items?.length) {
        setActiveId(data.items[0].id);
      }
    } catch (e) {
      setError(e.message || "Unable to load conversations.");
    } finally {
      setLoading(false);
    }
  }, [request]);

  const markRead = useCallback(async (convId, seq) => {
    try {
      const res = await request("chat/conversations/" + convId + "/read", "POST", { seq });
      setConversations((prev) => prev.map((c) => (c.id === convId ? { ...c, unreadCount: res.unreadCount } : c)));
    } catch {
      // Non-fatal
    }
  }, [request]);

  const loadMessages = useCallback(async (convId, { beforeSeq = null, afterSeq = null } = {}) => {
    if (!convId) return;
    setError("");
    const params = new URLSearchParams({ limit: "30" });
    if (beforeSeq !== null) params.set("beforeSeq", String(beforeSeq));
    if (afterSeq !== null) params.set("afterSeq", String(afterSeq));
    try {
      const data = await request("chat/conversations/" + convId + "/messages?" + params.toString());
      setMessages((prev) => (beforeSeq !== null || afterSeq !== null ? mergeMessages(prev, data.items || []) : (data.items || [])));
      if (beforeSeq !== null || afterSeq === null) setHasMore(Boolean(data.hasMore));
      if (data.lastSeq > lastSeqRef.current) lastSeqRef.current = data.lastSeq;
      if (data.items?.length && afterSeq === null && beforeSeq === null) {
        await markRead(convId, data.lastSeq);
      }
    } catch (e) {
      setError(e.message || "Unable to load messages.");
      if (e.status === 403 || e.status === 404) {
        setMessages([]);
        await loadConversations();
      }
    }
  }, [request, markRead, loadConversations]);

  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (initialConversationId) setActiveId(initialConversationId);
  }, [initialConversationId]);

  useEffect(() => {
    const socket = io({ path: "/socket.io", withCredentials: true });
    socketRef.current = socket;
    socket.on("connect", () => {
      setConnected(true);
      if (activeIdRef.current) {
        socket.emit("chat:join", { conversationId: activeIdRef.current, afterSeq: lastSeqRef.current }, (ack) => {
          if (ack?.items?.length) {
            setMessages((prev) => mergeMessages(prev, ack.items));
            lastSeqRef.current = Math.max(lastSeqRef.current, ack.lastSeq || 0);
          }
        });
      }
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("chat:message", (msg) => {
      if (msg.conversationId === activeIdRef.current) {
        setMessages((prev) => mergeMessages(prev, [msg]));
        lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq || 0);
        markRead(msg.conversationId, msg.seq);
      }
    });
    socket.on("chat:unread", (ev) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== ev.conversationId) return c;
          const isCurrent = ev.conversationId === activeIdRef.current;
          return {
            ...c,
            lastSeq: Math.max(c.lastSeq, ev.lastSeq || 0),
            lastMessagePreview: ev.preview || c.lastMessagePreview,
            unreadCount: isCurrent ? 0 : (c.unreadCount || 0) + 1,
          };
        }),
      );
    });
    socket.on("chat:revoked", (ev) => {
      if (ev.all || ev.conversationId === activeIdRef.current) {
        setMessages([]);
        setActiveId(null);
        setError("Your access to this conversation was revoked.");
        loadConversations();
      }
    });
    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [markRead, loadConversations]);

  useEffect(() => {
    if (!activeId) return;
    lastSeqRef.current = 0;
    loadMessages(activeId);
    const socket = socketRef.current;
    if (socket?.connected) {
      socket.emit("chat:join", { conversationId: activeId });
    }
    return () => {
      if (socket?.connected) socket.emit("chat:leave", { conversationId: activeId });
    };
  }, [activeId, loadMessages]);

  async function startConversation(event) {
    event.preventDefault();
    if (!newDriveId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const emails = newEmails.split(",").map((s) => s.trim()).filter(Boolean);
      const conv = await request("chat/conversations", "POST", {
        driveId: newDriveId,
        participantEmails: emails,
      });
      setNewEmails("");
      setActiveId(conv.id);
      await loadConversations();
      setNotice("Conversation ready.");
    } catch (e) {
      setError(e.message || "Could not start conversation.");
    } finally {
      setBusy(false);
    }
  }

  async function send(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!activeId || !text) return;
    setBusy(true);
    setError("");
    const clientMessageId = crypto.randomUUID();
    try {
      const res = await request("chat/conversations/" + activeId + "/messages", "POST", {
        text,
        clientMessageId,
      });
      setDraft("");
      if (res?.message) {
        setMessages((prev) => mergeMessages(prev, [res.message]));
        lastSeqRef.current = Math.max(lastSeqRef.current, res.message.seq || 0);
      }
    } catch (e) {
      setError(e.message || "Could not send message.");
    } finally {
      setBusy(false);
    }
  }

  async function removeParticipant(userId) {
    if (!activeId) return;
    setBusy(true);
    setError("");
    try {
      await request("chat/conversations/" + activeId + "/participants/remove", "POST", { userId });
      setNotice("Participant removed.");
      await loadConversations();
    } catch (e) {
      setError(e.message || "Could not remove participant.");
    } finally {
      setBusy(false);
    }
  }

  async function submitReport(messageId) {
    if (!reportReason.trim()) return;
    setBusy(true);
    setError("");
    try {
      await request("chat/messages/" + messageId + "/report", "POST", { reason: reportReason.trim() });
      setReportingId(null);
      setReportReason("");
      setNotice("Message reported for moderation review.");
    } catch (e) {
      setError(e.message || "Could not report message.");
    } finally {
      setBusy(false);
    }
  }

  const activeConv = conversations.find((c) => c.id === activeId) || null;

  return (
    <section className="profile-section" aria-label="Drive chat">
      <div className="line">
        <h2><MessageSquare size={18} aria-hidden="true" /> Drive messages</h2>
        <span className="muted">{connected ? "Live" : "Reconnecting..."}</span>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      {drives.length > 0 && (
        <form className="campus-inline-form" onSubmit={startConversation}>
          <label>
            Campus drive
            <select required value={newDriveId} onChange={(e) => setNewDriveId(e.target.value)}>
              <option value="">Select drive</option>
              {drives.map((d) => (
                <option key={d.id} value={d.id}>{d.companyName} — {d.role}</option>
              ))}
            </select>
          </label>
          {isOfficer && (
            <label>
              Participant emails (comma-separated)
              <input value={newEmails} onChange={(e) => setNewEmails(e.target.value)} placeholder="student@college.edu" />
            </label>
          )}
          <button type="submit" className="primary" disabled={busy || !newDriveId}>
            {isOfficer ? "Start thread" : "Message placement office"}
          </button>
        </form>
      )}

      {loading && <p role="status">Loading conversations...</p>}
      {!loading && !conversations.length && (
        <p className="muted">No drive conversations yet.</p>
      )}

      {conversations.length > 0 && (
        <div className="chat-layout">
          <aside className="chat-sidebar" aria-label="Conversations">
            <ul className="campus-list">
              {conversations.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={"chat-conv-btn" + (c.id === activeId ? " active" : "")}
                    aria-current={c.id === activeId ? "true" : undefined}
                    onClick={() => setActiveId(c.id)}
                  >
                    <div className="line">
                      <strong>{c.title || c.driveLabel}</strong>
                      {c.unreadCount > 0 && <span className="notif-badge">{c.unreadCount}</span>}
                    </div>
                    <div className="muted">{c.lastMessagePreview || "No messages yet"}</div>
                  </button>
                </li>
              ))}
            </ul>
          </aside>

          <div className="chat-thread">
            {activeConv ? (
              <>
                <div className="line">
                  <div>
                    <strong>{activeConv.title}</strong>
                    <div className="muted">
                      Participants: {activeConv.participants.map((p) => p.email).join(", ")}
                    </div>
                  </div>
                  <button type="button" onClick={() => loadMessages(activeConv.id, { afterSeq: lastSeqRef.current })}>
                    <RefreshCw size={14} aria-hidden="true" /> Sync
                  </button>
                </div>

                {isOfficer && (
                  <div className="campus-actions-row">
                    {activeConv.participants.map((p) => (
                      <button key={p.id} type="button" className="danger" disabled={busy} onClick={() => removeParticipant(p.id)}>
                        Remove {p.email}
                      </button>
                    ))}
                  </div>
                )}

                {hasMore && (
                  <button type="button" onClick={() => loadMessages(activeConv.id, { beforeSeq: messages[0]?.seq })}>
                    Load older messages
                  </button>
                )}

                <ul className="chat-messages" aria-live="polite">
                  {!messages.length && <li className="muted">No messages yet. Say hello below.</li>}
                  {messages.map((m) => (
                    <li key={m.id} className="chat-message">
                      <div className="line">
                        <strong>{m.senderEmail} <span className="campus-badge">{m.senderRole}</span></strong>
                        <time className="muted">{new Date(m.createdAt).toLocaleString("en-IN")}</time>
                      </div>
                      <p className="chat-text">{m.text}</p>
                      <button
                        type="button"
                        className="chat-report-btn"
                        onClick={() => setReportingId(reportingId === m.id ? null : m.id)}
                      >
                        <Flag size={13} aria-hidden="true" /> Report
                      </button>
                      {reportingId === m.id && (
                        <div className="company-report-box">
                          <input
                            aria-label="Report reason"
                            placeholder="Reason for report"
                            maxLength={300}
                            value={reportReason}
                            onChange={(e) => setReportReason(e.target.value)}
                          />
                          <button type="button" disabled={busy} onClick={() => submitReport(m.id)}>Submit report</button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>

                <form className="chat-compose" onSubmit={send}>
                  <label className="sr-only" htmlFor="chat-input">Message text</label>
                  <textarea
                    id="chat-input"
                    rows={2}
                    maxLength={2000}
                    placeholder="Write a plain-text message..."
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    disabled={busy}
                  />
                  <button type="submit" className="primary" disabled={busy || !draft.trim()}>
                    <Send size={15} aria-hidden="true" /> Send
                  </button>
                </form>
              </>
            ) : (
              <p className="muted">Select a conversation to view messages.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
