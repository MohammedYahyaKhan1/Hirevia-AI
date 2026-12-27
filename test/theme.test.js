import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");

test("appearance is restored before styles and React, with a safe System fallback", () => {
  const bootstrap = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  assert.ok(html.indexOf(bootstrap) < html.indexOf('rel="stylesheet"'));
  assert.ok(html.indexOf(bootstrap) < html.indexOf('type="module"'));
  for (const stored of ["light", "dark", "system", "invalid", null, "blocked"]) {
    const dataset = {};
    const localStorage = { getItem(key) {
      assert.equal(key, "shortlane-theme");
      if (stored === "blocked") throw Error("No storage");
      return stored;
    } };
    runInNewContext(bootstrap, { document: { documentElement: { dataset } }, localStorage });
    assert.equal(dataset.theme, ["light", "dark"].includes(stored) ? stored : undefined);
  }
  assert.match(css, /:root\s*{\s*color-scheme: light dark;/);
});

function luminance(hex) {
  const channels = hex.match(/../g).map(n => parseInt(n, 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

for (const [index, mode] of ["light", "dark"].entries()) {
  test(mode + " text, badges and focus indicators have readable contrast", () => {
    const colors = {};
    for (const [, key, light, dark] of css.matchAll(/--([\w-]+): light-dark\(#(\w{6}), #(\w{6})\)/g))
      colors[key] = luminance([light, dark][index]);
    function check(fg, bg, min = 4.5) {
      const a = colors[fg], b = colors[bg];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(ratio >= min, fg + " on " + bg + " = " + ratio);
    }
    for (const bg of ["surface", "canvas", "field", "subtle", "hover"]) {
      for (const fg of ["text", "muted", "label", "link", "danger"]) check(fg, bg);
      check("focus", bg, 3);
    }
    for (const name of ["applied", "screening", "interview", "offer", "closed", "urgent", "warning"])
      check(name, name + "-bg");
    for (const fg of ["nav-text", "nav-secondary", "brand"]) check(fg, "nav");
    check("control-border", "field", 3);
    check("on-action", "action");
    check("on-action", "action-hover");
    check("on-destructive", "destructive");
    check("link", "warning-bg");
    check("link", "applied-bg");
  });
}
