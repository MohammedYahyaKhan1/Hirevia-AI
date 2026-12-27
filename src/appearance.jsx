import React, { useEffect, useState } from "react";
import { Sun, Moon, Monitor } from "lucide-react";

const storageKey = "shortlane-theme";
const choices = [["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "System", Monitor]];

function apply(choice) {
  const root = document.documentElement;
  if (choice === "light" || choice === "dark") root.dataset.theme = choice;
  else delete root.dataset.theme;
}

export function saveThemePreference(choice) {
  apply(choice);
  let warning = "";
  try {
    localStorage.setItem(storageKey, choice);
  } catch (error) {
    console.error("Could not save the theme preference.", error);
    warning = "Your browser blocked storage. This choice applies until you reload.";
  }
  window.dispatchEvent(new CustomEvent("hirevia-theme-change", { detail: choice }));
  return warning;
}

// Keep other open pages in sync, even when settings is closed.
window.addEventListener("storage", event => {
  if (event.key === storageKey || event.key === null) apply(event.newValue);
});

export function Appearance() {
  const [choice, setChoice] = useState(document.documentElement.dataset.theme || "system");
  const [warning, setWarning] = useState("");
  useEffect(() => {
    function sync(event) {
      if (event.key !== storageKey && event.key !== null) return;
      setChoice(document.documentElement.dataset.theme || "system");
      setWarning("");
    }
    function syncLocal(event) {
      setChoice(event.detail);
      setWarning("");
    }
    window.addEventListener("storage", sync);
    window.addEventListener("hirevia-theme-change", syncLocal);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("hirevia-theme-change", syncLocal);
    };
  }, []);

  function choose(value) {
    setChoice(value);
    setWarning(saveThemePreference(value));
  }

  return (
    <article className="profile-section appearance">
      <fieldset aria-describedby="theme-help">
        <legend>Appearance</legend>
        <p className="muted" id="theme-help">Changes apply immediately in this browser. System follows your device.</p>
        <div className="theme-options">
          {choices.map(([value, label, Icon]) => (
            <label key={value} className={choice === value ? "selected" : ""}>
              <Icon size={18} aria-hidden="true" />
              {label}
              <input type="radio" name="theme" checked={choice === value}
                value={value} onChange={() => choose(value)} />
            </label>
          ))}
        </div>
      </fieldset>
      {warning && <p role="status">{warning}</p>}
    </article>
  );
}
