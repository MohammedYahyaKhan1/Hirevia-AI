import {useState,useRef,useEffect,useCallback} from "react";
import {io} from "socket.io-client";
import {registerServiceWorker} from "./pwa.js";
function mergeNotifications(existing, incoming) {
  const map = new Map();
  for (const item of existing) map.set(item.id, item);
  for (const item of incoming) map.set(item.id, item);
  return [...map.values()].sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
}

export function useNotifications(authenticated, enabled = true) {
  const [demoEnabled,setDemoEnabled] = useState(false);
  const [toast,setToast] = useState("");
  const [preview,setPreview] = useState(null);
  const shown = useRef(new Set());
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""),4000);
    return () => clearTimeout(timer);
  },[toast]);
  const [items, setItems] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [connection, setConnection] = useState("connecting");
  const latestSeqRef = useRef(0);
  const socketRef = useRef(null);
  const mountedRef = useRef(true);

  const inboxQuery = useRef("&view=All");
  const searchRequest = useRef(null);
  const loadInitial = useCallback(async ({ silent = false } = {}) => {
    if (!enabled) return;
    if (!silent) setLoading(true);
    setError("");
    try {
      searchRequest.current?.abort();
      const controller = new AbortController();
      searchRequest.current = controller;
      const data = await authenticated("notifications?limit=30"+inboxQuery.current,"GET",undefined,undefined,controller.signal);
      if (controller.signal.aborted) return;
      if (!mountedRef.current) return;
      setDemoEnabled(data.demoEnabled);
      setItems(data.items || []);
      setUnreadCount(data.unreadCount ?? 0);
      setHasMore(Boolean(data.hasMore));
      latestSeqRef.current = Math.max(latestSeqRef.current, data.latestSeq ?? 0);
    } catch (e) {
      if (mountedRef.current && e.name!=="AbortError") setError(e.message || "Unable to load notifications.");
    } finally {
      if (mountedRef.current && !silent) setLoading(false);
    }
  }, [authenticated, enabled]);

  const searchInbox = useCallback(params=>{
    const next="&"+new URLSearchParams(params);
    if(next===inboxQuery.current) return;
    inboxQuery.current=next;
    loadInitial();
  },[loadInitial]);

  const fetchMissed = useCallback(async () => {
    if (!enabled) return;
    try {
      const after = latestSeqRef.current;
      const data = await authenticated("notifications?afterSeq=" + after + "&limit=100");
      if (!mountedRef.current) return;
      if (data.items?.length) {
        setItems((prev) => mergeNotifications(prev, data.items));
      }
      setUnreadCount(data.unreadCount ?? 0);
      latestSeqRef.current = Math.max(latestSeqRef.current, data.latestSeq ?? 0);
    } catch {
      // Keep existing state; explicit refresh surfaces errors.
    }
  }, [authenticated, enabled]);

  const loadMore = useCallback(async () => {
    if (!items.length) return loadInitial();
    const oldestSeq = items[items.length - 1]?.seq;
    if (!oldestSeq) return;
    setError("");
    try {
      const query=inboxQuery.current;
      const data = await authenticated("notifications?beforeSeq=" + oldestSeq + "&limit=30"+query);
      if(query!==inboxQuery.current) return;
      if (!mountedRef.current) return;
      setItems((prev) => mergeNotifications(prev, data.items || []));
      setUnreadCount(data.unreadCount ?? 0);
      setHasMore(Boolean(data.hasMore));
    } catch (e) {
      if (mountedRef.current) setError(e.message || "Unable to load older notifications.");
    }
  }, [authenticated, items]);

  const markRead = useCallback(async (id) => {
    setError("");
    try {
      const data = await authenticated("notifications/" + id + "/read", "POST");
      if (!mountedRef.current) return;
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, readAt: data.notification.readAt } : item)),
      );
      setUnreadCount(data.unreadCount ?? 0);
    } catch (e) {
      if (mountedRef.current) setError(e.message || "Could not mark notification read.");
    }
  }, [authenticated]);

  const markAllRead = useCallback(async () => {
    setError("");
    try {
      await authenticated("notifications/read-all", "POST");
      if (!mountedRef.current) return;
      const now = new Date().toISOString();
      setItems((prev) => prev.map((item) => (item.readAt ? item : { ...item, readAt: now })));
      setUnreadCount(0);
    } catch (e) {
      if (mountedRef.current) setError(e.message || "Could not mark all notifications read.");
    }
  }, [authenticated]);

  const remove = useCallback(async (id) => {
    setError("");
    try {
      await authenticated("notifications/" + id, "DELETE");
      if (!mountedRef.current) return;
      setItems(prev => prev.filter(n => n.id !== id));
      const data = await authenticated("notifications/unread-count");
      setUnreadCount(data.unreadCount);
    } catch (e) {
      if (mountedRef.current) setError(e.message || "Could not delete notification.");
    }
  }, [authenticated]);

  useEffect(() => {
    function refresh(event) {
      if (!event.detail?.startsWith("notifications/")) loadInitial({silent:true});
    }
    window.addEventListener("shortlane:change",refresh);
    return () => window.removeEventListener("shortlane:change",refresh);
  },[loadInitial]);

  function changed({notification,unreadCount}) {
    setItems(prev => prev.map(row => row.id === notification.id ? notification : row));
    setUnreadCount(unreadCount);
  }
  async function update(id,action) {
    setError("");
    try {
      changed(await authenticated("notifications/"+id,"PATCH",{action}));
      return true;
    } catch (e) { setError(e.message); return false; }
  }
  async function seed(reset) {
    setLoading(true);
    try {
      await authenticated("notifications/demo","POST",{reset,zone:Intl.DateTimeFormat().resolvedOptions().timeZone});
      await loadInitial();
      setToast(reset ? "Demo notifications reset" : "Demo notifications loaded");
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) return;

    registerServiceWorker();
    authenticated("notifications/check","POST").catch(()=>{}).then(()=>{
      if (mountedRef.current) loadInitial();
    });

    const socket = io({
      path: "/socket.io",
      withCredentials: true,
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    });
    socketRef.current = socket;
    socket.on("tracker:changed", ({module}) => {
      window.dispatchEvent(new CustomEvent("shortlane:remote",{detail:module}));
    });
    socket.on("notification:changed",changed);
    socket.on("notification:reload",() => loadInitial({silent:true}));
    async function check() {
      if (document.hidden) return;
      try {
        await authenticated("notifications/check","POST");
        if (!socket.connected) await fetchMissed();
      } catch { /* Retry on the next interval. */ }
    }
    let connected = false;
    const timer = setInterval(check,60000);
    let triedRefresh = false;

    socket.on("connect", () => {
      if (!mountedRef.current) return;
      triedRefresh = false;
      setConnection("live");
      // Catch up on any notifications missed while disconnected or offline.
      if (connected) fetchMissed();
      connected = true;
    });

    socket.on("disconnect", () => {
      if (!mountedRef.current) return;
      setConnection(navigator.onLine ? "reconnecting" : "offline");
    });

    socket.on("connect_error", async (err) => {
      if (!mountedRef.current) return;
      setConnection(navigator.onLine ? "reconnecting" : "offline");
      if (err?.message === "UNAUTHORIZED" && !triedRefresh) {
        triedRefresh = true;
        try {
          await fetch("/api/auth/refresh", {
            method: "POST",
            headers: { "X-Shortlane": "1" },
          });
          if (mountedRef.current) socket.connect();
        } catch {
          // Will re-sync on next authenticated request.
        }
      }
    });

    socket.on("campus:demo", ({ version }) => window.dispatchEvent(new CustomEvent("campus-demo", { detail: version })));
    socket.on("notification:new", ({ notification, unreadCount: count }) => {
      if (!mountedRef.current || !notification) return;
      if (notification.driveId) window.dispatchEvent(new CustomEvent("shortlane:remote",{detail:"campus"}));
      if (!shown.current.has(notification.id)) {
        shown.current.add(notification.id);
        setToast(notification.title);
      }
      setItems((prev) => mergeNotifications(prev, [notification]));
      if (typeof count === "number") setUnreadCount(count);
      latestSeqRef.current = Math.max(latestSeqRef.current, notification.seq ?? 0);
    });

    socket.on("notification:read", ({ id, readAt, unreadCount: count }) => {
      if (!mountedRef.current) return;
      setItems((prev) => prev.map((item) => (item.id === id ? { ...item, readAt } : item)));
      if (typeof count === "number") setUnreadCount(count);
    });

    socket.on("notification:read-all", ({ readAt }) => {
      if (!mountedRef.current) return;
      const stamp = readAt || new Date().toISOString();
      setItems((prev) => prev.map((item) => (item.readAt ? item : { ...item, readAt: stamp })));
      setUnreadCount(0);
    });

    socket.on("notification:deleted", ({ id, unreadCount: count }) => {
      if (!mountedRef.current) return;
      setItems((prev) => prev.filter((item) => item.id !== id));
      if (typeof count === "number") setUnreadCount(count);
    });

    function onOnline() {
      setConnection("reconnecting");
      fetchMissed();
      if (!socket.connected) socket.connect();
    }
    function onOffline() {
      setConnection("offline");
    }
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      mountedRef.current = false;
      searchRequest.current?.abort();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      clearInterval(timer);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [enabled, loadInitial, fetchMissed]);

  return {
    items, searchInbox, update, seed, demoEnabled, toast, preview, setPreview,
    unreadCount,
    loading,
    error,
    hasMore,
    connection,
    refresh: () => loadInitial(),
    loadMore,
    markRead,
    markAllRead,
    remove,
  };
}

