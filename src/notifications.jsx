import { Bell, Trash2, Wifi, WifiOff } from "lucide-react";
import Inbox from "./inbox.jsx";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";

import {
  getCurrentPushSubscription,
  pushSupported,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
} from "./pwa.js";

const CATEGORY_LABELS = {
  applicationUpdates: {
    label: "Application updates",
    desc: "Stage changes on your tracked applications.",
  },
  interviews: {
    label: "Interviews",
    desc: "Scheduled, updated, attended, or cancelled rounds.",
  },
  reminders: {
    label: "Reminders",
    desc: "Follow-ups, deadlines, and assessments.",
  },
  goals: {
    label: "Goals",
    desc: "Daily target nudges and weekly summaries.",
  },
};

const CATEGORY_KEYS = Object.keys(CATEGORY_LABELS);

export function NotificationBell({ unreadCount, onClick }) {
  const label = unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications";
  return (
    <button type="button" className="notif-bell" onClick={onClick} aria-label={label}>
      <Bell size={16} aria-hidden="true" />
      <span>Notifications</span>
      {unreadCount > 0 && (
        <span className="notif-badge" aria-hidden="true">
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      )}
    </button>
  );
}

function PreferencesPanel({ request, onTestSent }) {
  const [prefs, setPrefs] = useState(null);
  const [pushInfo, setPushInfo] = useState({ configured: false, publicKey: null });
  const [emailInfo, setEmailInfo] = useState({ configured: true });
  const [subscriptions, setSubscriptions] = useState([]);
  const [deviceEndpoint, setDeviceEndpoint] = useState(null);
  const [status, setStatus] = useState("Loading preferences...");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pushBusy, setPushBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    setStatus("Loading preferences...");
    try {
      const data = await request("notifications/preferences");
      setPrefs(data.preferences);
      setPushInfo(data.push || { configured: false, publicKey: null });
      setEmailInfo(data.email || { configured: true });
      setSubscriptions(data.subscriptions || []);
      const current = await getCurrentPushSubscription();
      setDeviceEndpoint(current?.endpoint || null);
    } catch (e) {
      setError(e.message || "Could not load preferences.");
    } finally {
      setStatus("");
    }
  }, [request]);

  useEffect(() => { load(); }, [load]);

  function toggleGlobal(key, value) {
    setNotice("");
    setPrefs((prev) => ({ ...prev, [key]: value }));
  }

  function toggleCategory(cat, channel, value) {
    setNotice("");
    setPrefs((prev) => ({
      ...prev,
      categories: {
        ...prev.categories,
        [cat]: { ...prev.categories[cat], [channel]: value },
      },
    }));
  }

  async function save(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setStatus("Saving...");
    try {
      const data = await request("notifications/preferences", "PUT", prefs);
      setPrefs(data.preferences);
      setNotice("Notification preferences saved.");
    } catch (e) {
      setError(e.message || "Failed to save preferences.");
    } finally {
      setStatus("");
    }
  }

  async function enablePushOnDevice() {
    setError("");
    setNotice("");
    setPushBusy(true);
    try {
      const sub = await subscribeBrowserPush(pushInfo.publicKey);
      const saved = await request("notifications/push/subscribe", "POST", sub);
      setDeviceEndpoint(sub.endpoint);
      setSubscriptions((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
      if (!prefs.pushEnabled) {
        const next = { ...prefs, pushEnabled: true };
        const updated = await request("notifications/preferences", "PUT", next);
        setPrefs(updated.preferences);
      }
      setNotice("Push notifications enabled on this device. Lock-screen messages stay generic for privacy.");
    } catch (e) {
      setError(e.message || "Could not enable push notifications.");
    } finally {
      setPushBusy(false);
    }
  }

  async function disablePushOnDevice() {
    setError("");
    setNotice("");
    setPushBusy(true);
    try {
      const endpoint = await unsubscribeBrowserPush();
      if (endpoint) {
        await request("notifications/push/unsubscribe", "POST", { endpoint });
      }
      setDeviceEndpoint(null);
      await load();
      setNotice("This device has been unsubscribed from push notifications.");
    } catch (e) {
      setError(e.message || "Could not unsubscribe this device.");
    } finally {
      setPushBusy(false);
    }
  }

  async function removeSubscription(id) {
    setError("");
    setNotice("");
    try {
      await request("notifications/push/subscriptions/" + id, "DELETE");
      setSubscriptions((prev) => prev.filter((item) => item.id !== id));
      setNotice("Subscription removed.");
    } catch (e) {
      setError(e.message || "Could not remove subscription.");
    }
  }

  async function sendTest() {
    setError("");
    setNotice("");
    setStatus("Sending test...");
    try {
      await request("notifications/test", "POST");
      setNotice("Test notification sent.");
      onTestSent?.();
    } catch (e) {
      setError(e.message || "Could not send test notification.");
    } finally {
      setStatus("");
    }
  }

  if (!prefs) {
    return (
      <article className="profile-section">
        {status && <p role="status">{status}</p>}
        {error && (
          <p role="alert">
            {error} <button type="button" onClick={load}>Retry</button>
          </p>
        )}
      </article>
    );
  }

  const browserCanPush = pushSupported();

  return (
    <div className="notif-prefs">
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={save}>
        <article className="profile-section">
          <fieldset disabled={!!status}>
            <legend>Delivery channels</legend>
            <div className="checks notif-global-checks">
              <label>
                <input
                  type="checkbox"
                  checked={prefs.emailEnabled}
                  onChange={(e) => toggleGlobal("emailEnabled", e.target.checked)}
                />
                Email notifications (synced with Profile settings)
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={prefs.pushEnabled}
                  onChange={(e) => toggleGlobal("pushEnabled", e.target.checked)}
                />
                Web Push notifications (opt-in)
              </label>
            </div>
            {!emailInfo.configured && (
              <p className="muted">
                Email delivery is currently disabled on this server (EMAIL_ENABLED=false).
              </p>
            )}
            <p className="muted">
              Lock-screen push messages never include company names, roles, notes, meeting links, or codes.
            </p>
          </fieldset>
        </article>

        <article className="profile-section">
          <h2>Per-category preferences</h2>
          <div className="analytics-scroll">
            <table className="notif-pref-table">
              <thead>
                <tr>
                  <th scope="col">Category</th>
                  <th scope="col">In-app</th>
                  <th scope="col">Email</th>
                  <th scope="col">Push</th>
                </tr>
              </thead>
              <tbody>
                {CATEGORY_KEYS.map((cat) => (
                  <tr key={cat}>
                    <th scope="row">
                      <strong>{CATEGORY_LABELS[cat].label}</strong>
                      <span className="muted">{CATEGORY_LABELS[cat].desc}</span>
                    </th>
                    {["inApp", "email", "push"].map((channel) => (
                      <td key={channel}>
                        <input
                          type="checkbox"
                          aria-label={`${CATEGORY_LABELS[cat].label} ${channel === "inApp" ? "in-app" : channel}`}
                          checked={prefs.categories[cat][channel]}
                          disabled={!!status}
                          onChange={(e) => toggleCategory(cat, channel, e.target.checked)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="notif-actions-row">
            <button className="primary" disabled={!!status}>
              {status === "Saving..." ? "Saving..." : "Save preferences"}
            </button>
            <button type="button" disabled={!!status} onClick={sendTest}>
              Send test notification
            </button>
          </div>
        </article>
      </form>

      <article className="profile-section">
        <h2>Browser push subscriptions</h2>
        {!pushInfo.configured ? (
          <p className="muted">
            Web Push is not configured on this server. Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT to enable browser push delivery.
          </p>
        ) : !browserCanPush ? (
          <p className="muted">This browser does not support Web Push notifications.</p>
        ) : (
          <div className="notif-actions-row">
            {deviceEndpoint ? (
              <button type="button" disabled={pushBusy} onClick={disablePushOnDevice}>
                {pushBusy ? "Working..." : "Disable push on this device"}
              </button>
            ) : (
              <button type="button" className="primary" disabled={pushBusy} onClick={enablePushOnDevice}>
                {pushBusy ? "Working..." : "Enable push on this device"}
              </button>
            )}
          </div>
        )}

        {subscriptions.length === 0 ? (
          <p className="muted">No active push subscriptions.</p>
        ) : (
          <ul className="notif-sub-list">
            {subscriptions.map((sub) => (
              <li key={sub.id} className="line">
                <div>
                  <strong>{sub.userAgent}</strong>
                  <span className="muted">
                    Added {new Date(sub.createdAt).toLocaleString()}
                    {sub.lastUsedAt && ` · Last delivered ${new Date(sub.lastUsedAt).toLocaleString()}`}
                    {sub.lastError && ` · ${sub.lastError}`}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`Remove push subscription for ${sub.userAgent}`}
                  onClick={() => removeSubscription(sub.id)}
                >
                  <Trash2 size={15} aria-hidden="true" /> Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </article>
    </div>
  );
}

export default function Notifications({ state, request, close, navigateTo }) {
  const [tab, setTab] = useState("inbox");
  const connLabel =
    state.connection === "live"
      ? "Live"
      : state.connection === "offline"
        ? "Offline"
        : "Reconnecting…";

  return (
    <>
      <header>
        <div className="wrap line">
          <strong>
            <BrandLogo />
          </strong>
          <span className="notif-conn" role="status">
            {state.connection === "live" ? (
              <Wifi size={15} aria-hidden="true" />
            ) : (
              <WifiOff size={15} aria-hidden="true" />
            )}
            {connLabel}
          </span>
        </div>
      </header>
      <main className="wrap settings notifications-page">
        <div className="line settings-title">
          <div>
            <h1>
              Notifications{" "}
              {state.unreadCount > 0 && (
                <span className="notif-badge-lg">{state.unreadCount} unread</span>
              )}
            </h1>
            <p className="muted">Real-time updates, email preferences, and opt-in browser push.</p>
          </div>
        </div>

        <div className="view-switch" role="tablist" aria-label="Notifications sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "inbox"}
            aria-pressed={tab === "inbox"}
            onClick={() => setTab("inbox")}
          >
            Inbox
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "preferences"}
            aria-pressed={tab === "preferences"}
            onClick={() => setTab("preferences")}
          >
            Preferences
          </button>
        </div>

        {tab === "inbox" ? (
          <Inbox state={state} navigateTo={navigateTo} categories={CATEGORY_LABELS} />
        ) : (
          <PreferencesPanel request={request} onTestSent={state.refresh} />
        )}
      </main>
    </>
  );
}
