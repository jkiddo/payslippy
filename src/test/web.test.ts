import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

/**
 * Guards the "anonymous, nothing leaves your browser" promise. The page's Content-Security-Policy
 * is what enforces it, so lock down what it may contain.
 */
test("index.html: CSP only allows same-origin loads and there is no inline or remote code", async () => {
  const html = await readFile("web/index.html", "utf-8");
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  assert.ok(csp, "CSP meta tag is present");

  const directives: Record<string, string[]> = Object.fromEntries(
    csp
      .split(";")
      .map((d) => d.trim().split(/\s+/))
      .map(([k, ...v]) => [k!, v]),
  );
  assert.deepEqual(directives["default-src"], ["'none'"]);
  for (const name of ["script-src", "worker-src", "style-src", "connect-src"]) {
    assert.ok(directives[name]?.includes("'self'"), `${name} allows 'self'`);
  }
  // nothing may be allowed from anywhere but this origin (no hosts, wildcards, schemes, unsafe-*)
  const allowed = new Set(["'self'", "'none'", "'wasm-unsafe-eval'", "data:"]);
  for (const [name, values] of Object.entries(directives)) {
    for (const v of values) assert.ok(allowed.has(v), `${name}: unexpected source ${v}`);
  }
  assert.ok(!directives["script-src"]!.includes("data:"), "no data: scripts");
  assert.ok(!directives["connect-src"]!.includes("data:"), "no data: connections");

  // no remote resources, inline scripts or inline styles in the markup
  assert.doesNotMatch(html, /\ssrc="(?:https?:)?\/\//i, "no remote src");
  // the only remote href allowed is the plain "Fork me on GitHub" link: a navigation, not a load
  const remoteHrefs = [...html.matchAll(/\shref="((?:https?:)?\/\/[^"]*)"/gi)].map((m) => m[1]);
  assert.deepEqual(remoteHrefs, ["https://github.com/jkiddo/payslippy"], "remote hrefs");
  assert.doesNotMatch(html, /<link[^>]*href="(?:https?:)?\/\//i, "no remote stylesheets/icons");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, "no inline <script>");
  assert.doesNotMatch(html, /\sstyle=/i, "no inline style attributes");
  assert.doesNotMatch(html, /<form/i, "no forms");
});

test("web app source makes no network requests except for the bundled demo files", async () => {
  const src = await readFile("web/main.ts", "utf-8");
  const fetches = [...src.matchAll(/\bfetch\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(fetches, ["`demo/${name}`"]);
  for (const banned of [
    /XMLHttpRequest/,
    /WebSocket/,
    /sendBeacon/,
    /EventSource/,
    /innerHTML/,
    /insertAdjacentHTML/,
    /eval\(/,
  ]) {
    assert.doesNotMatch(src, banned, String(banned));
  }
});
