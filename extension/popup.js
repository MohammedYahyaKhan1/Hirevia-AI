import { extractFromPageSnapshot } from "./extractor.js";

const $ = (id) => document.getElementById(id);
const fields = ["company", "role", "location", "workMode", "sourceUrl", "requisitionId", "notes"];

function setStatus(msg) { $("status").textContent = msg; }
function setError(msg) { $("error").textContent = msg; }

function fillForm(data) {
  for (const key of fields) {
    if (key in data && data[key] !== undefined) $(key).value = data[key];
  }
}

function clearForm() {
  for (const key of fields) $(key).value = key === "workMode" ? "any" : "";
  setStatus("");
  setError("");
}

async function loadAuth() {
  const saved = await chrome.storage.local.get(["shortlaneOrigin", "shortlaneToken"]);
  $("origin").value = saved.shortlaneOrigin || "http://127.0.0.1:3000";
  $("token").value = saved.shortlaneToken || "";
  if (!saved.shortlaneToken) $("auth-panel").open = true;
}

$("save-auth").addEventListener("click", async () => {
  setError("");
  const origin = $("origin").value.trim().replace(/\/+$/, "");
  const token = $("token").value.trim();
  if (!origin || !/^https?:\/\//i.test(origin)) {
    return setError("Enter a valid Hirevia AI origin URL.");
  }
  await chrome.storage.local.set({ shortlaneOrigin: origin, shortlaneToken: token });
  setStatus("Connection settings saved.");
  $("auth-panel").open = false;
});

$("read-page").addEventListener("click", async () => {
  setError("");
  setStatus("Reading active tab...");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https?:\/\//i.test(tab.url || "")) {
      const unsupported = extractFromPageSnapshot({ url: tab?.url || "" });
      setStatus("");
      return setError(unsupported.reason);
    }
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        url: location.href,
        jsonLdBlocks: [...document.querySelectorAll('script[type="application/ld+json"]')].map((el) => el.textContent || ""),
        h1: document.querySelector("h1")?.textContent || "",
        ogTitle: document.querySelector('meta[property="og:title"]')?.getAttribute("content") || "",
        siteName: document.querySelector('meta[property="og:site_name"]')?.getAttribute("content") || "",
      }),
    });
    const extracted = extractFromPageSnapshot(result || { url: tab.url });
    fillForm(extracted);
    if (!extracted.supported) {
      setStatus("");
      setError(extracted.reason);
    } else {
      setStatus(`Loaded from ${extracted.source}. Review before saving.`);
    }
  } catch {
    setStatus("");
    setError("Cannot read this page. Enter job details manually below.");
  }
});

$("cancel").addEventListener("click", () => {
  clearForm();
  window.close();
});

$("job-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  setError("");
  setStatus("Saving to Hirevia AI...");
  const { shortlaneOrigin, shortlaneToken } = await chrome.storage.local.get(["shortlaneOrigin", "shortlaneToken"]);
  if (!shortlaneToken) {
    $("auth-panel").open = true;
    setStatus("");
    return setError("Configure an extension token first.");
  }
  const origin = (shortlaneOrigin || "http://127.0.0.1:3000").replace(/\/+$/, "");
  const payload = {
    company: $("company").value.trim(),
    role: $("role").value.trim(),
    location: $("location").value.trim(),
    workMode: $("workMode").value,
    sourceUrl: $("sourceUrl").value.trim(),
    externalId: $("requisitionId").value.trim(),
    notes: $("notes").value.trim(),
  };
  try {
    const res = await fetch(origin + "/api/extension/save-job", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shortlane": "1",
        Authorization: `Bearer ${shortlaneToken}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatus("");
      return setError(data.error || `Save failed (HTTP ${res.status}).`);
    }
    const notes = [];
    if (data.duplicate) notes.push("Already in your saved jobs.");
    if (data.duplicateApplication) notes.push("Matches an existing tracked application.");
    setStatus(`Saved! ${notes.join(" ")}`.trim());
  } catch {
    setStatus("");
    setError("Could not reach Hirevia AI server.");
  }
});

loadAuth();
