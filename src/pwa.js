let registrationPromise = null;
const updateListeners = new Set();

function notifyUpdate(reg) {
  for (const listener of updateListeners) listener(reg);
}

export function onServiceWorkerUpdate(listener) {
  updateListeners.add(listener);
  return () => updateListeners.delete(listener);
}

export function registerServiceWorker() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return Promise.resolve(null);
  if (!registrationPromise) {
    registrationPromise = navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          notifyUpdate(reg);
        }
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              notifyUpdate(reg);
            }
          });
        });
        return reg;
      })
      .catch(() => null);
  }
  return registrationPromise;
}

export function applyServiceWorkerUpdate(reg) {
  if (!reg?.waiting) return false;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  reg.waiting.postMessage({ type: "SKIP_WAITING" });
  return true;
}

export function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replaceAll("-", "+").replaceAll("_", "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export function pushSupported() {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export async function getCurrentPushSubscription() {
  if (!pushSupported()) return null;
  const reg = await registerServiceWorker();
  if (!reg) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeBrowserPush(publicKey) {
  if (!pushSupported()) throw Error("Web Push is not supported in this browser.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw Error(
      permission === "denied"
        ? "Notifications are blocked in your browser settings."
        : "Notification permission was not granted.",
    );
  }
  const reg = (await registerServiceWorker()) || (await navigator.serviceWorker.ready);
  if (!reg) throw Error("Service worker could not be registered.");
  const existing = await reg.pushManager.getSubscription();
  const sub =
    existing ||
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }));
  const json = sub.toJSON();
  return {
    endpoint: json.endpoint,
    keys: {
      p256dh: json.keys?.p256dh || "",
      auth: json.keys?.auth || "",
    },
  };
}

export async function unsubscribeBrowserPush() {
  const sub = await getCurrentPushSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  try {
    await sub.unsubscribe();
  } catch {
    // Still let the server remove the endpoint record.
  }
  return endpoint;
}

export async function clearServiceWorkerCache() {
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      reg?.active?.postMessage({ type: "CLEAR_CACHE" });
    } catch {
      // Non-fatal.
    }
  }
  try {
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch {
    // Non-fatal.
  }
}

// Clear all user-specific client state on logout so a second account on the same device starts clean.
export async function clearClientUserData() {
  await clearServiceWorkerCache();
  try {
    sessionStorage.clear();
  } catch {
    // Storage may be unavailable.
  }
  try {
    const preserve = new Set(["shortlane-theme", "shortlane-account"]);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && !preserve.has(key)) localStorage.removeItem(key);
    }
    localStorage.setItem("shortlane-account", String(Date.now()));
  } catch {
    // Storage may be unavailable.
  }
}
