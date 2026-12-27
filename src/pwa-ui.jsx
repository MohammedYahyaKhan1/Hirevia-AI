import React, { useEffect, useState } from "react";
import { Download, RefreshCw, WifiOff, X } from "lucide-react";
import { BRAND } from "../branding.js";
import { applyServiceWorkerUpdate, onServiceWorkerUpdate, registerServiceWorker } from "./pwa.js";

export function PwaStatusBar() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [updateReg, setUpdateReg] = useState(null);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [showGuide, setShowGuide] = useState(false);
  const [installed, setInstalled] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia?.("(display-mode: standalone)").matches || window.navigator?.standalone === true;
  });

  useEffect(() => {
    registerServiceWorker();
    const offUpdate = onServiceWorkerUpdate((reg) => setUpdateReg(reg));
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    const onBeforeInstall = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
      setShowGuide(false);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      offUpdate();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function install() {
    if (!installPrompt) {
      setShowGuide((prev) => !prev);
      return;
    }
    installPrompt.prompt();
    try {
      const choice = await installPrompt.userChoice;
      if (choice?.outcome === "accepted") setInstalled(true);
    } finally {
      setInstallPrompt(null);
    }
  }

  return (
    <div className="wrap pwa-banners">
      {!online && (
        <div className="pwa-banner offline" role="status" aria-live="assertive">
          <WifiOff size={16} aria-hidden="true" />
          <span>You are offline. Private records cannot be fetched or saved until you reconnect.</span>
        </div>
      )}

      {updateReg && (
        <div className="pwa-banner update" role="status" aria-live="polite">
          <RefreshCw size={16} aria-hidden="true" />
          <span>A new version of {BRAND.name} is available.</span>
          <div className="pwa-banner-actions">
            <button type="button" className="primary" onClick={() => applyServiceWorkerUpdate(updateReg)}>
              Reload to update
            </button>
            <button type="button" onClick={() => setUpdateReg(null)}>Later</button>
          </div>
        </div>
      )}

      {!installed && (
        <div className="pwa-install-row">
          <button type="button" className="pwa-install-btn" onClick={install}>
            <Download size={15} aria-hidden="true" />
            {installPrompt ? `Install ${BRAND.shortName} app` : "Install app guide"}
          </button>
          {showGuide && (
            <div className="pwa-guide" role="region" aria-label="Install instructions">
              <div className="line">
                <strong>Install {BRAND.name}</strong>
                <button type="button" aria-label="Close install instructions" onClick={() => setShowGuide(false)}>
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
              <ul>
                <li><strong>Chrome / Edge (Desktop &amp; Android):</strong> Open the browser menu and select <em>Install {BRAND.name}</em> or click the install icon in the address bar.</li>
                <li><strong>Safari (iOS / iPadOS):</strong> Tap <em>Share</em> and choose <em>Add to Home Screen</em>.</li>
              </ul>
              <p className="muted">Only versioned static app assets are cached. Authenticated APIs, documents, and personal data stay private and out of shared caches.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
