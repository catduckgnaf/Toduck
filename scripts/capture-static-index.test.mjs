import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { missingAssets, selfHostShell } from "./capture-static-index.mjs";

test("static shell must point at files that exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "toduck-static-"));
  await writeFile(join(dir, "app.js"), "export {}");
  const html = '<script type="module" src="/app.js"></script><link rel="stylesheet" href="/missing.css">';
  assert.deepEqual(missingAssets(html, dir), ["/missing.css"]);
});

test("self-hosted shell drops the app-builder platform tags and keeps the app's own", () => {
  const html =
    '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"/>' +
    '<link rel="manifest" href="/manifest.webmanifest"/><link rel="apple-touch-icon" href="/__grok/icon-180.png"/>' +
    '<link rel="manifest" href="/__grok/manifest.webmanifest"><meta name="apple-mobile-web-app-title" content="Toduck">' +
    '<meta name="grok-project-id" content="abc"><meta property="grok:app_id" content="abc">' +
    '<script src="https://grok.com/grok-app-builder/extensions.js" data-project-id="abc" defer></script></head>' +
    '<body><script>window.boot = 1;</script><script type="module" src="/assets/index-abc.js"></script></body></html>';
  const shell = selfHostShell(html);
  assert.equal(shell.includes("grok.com"), false);
  assert.equal(shell.includes("/__grok/manifest"), false);
  assert.equal(shell.includes("grok-project-id"), false);
  assert.equal(shell.includes("grok:app_id"), false);
  // The app's own manifest, icon, title, and scripts are untouched.
  assert.equal(shell.match(/rel="manifest"/g)?.length, 1);
  assert.ok(shell.includes('<link rel="manifest" href="/manifest.webmanifest"/>'));
  assert.ok(shell.includes('<link rel="apple-touch-icon" href="/__grok/icon-180.png"/>'));
  assert.ok(shell.includes('<meta name="apple-mobile-web-app-title" content="Toduck">'));
  assert.ok(shell.includes("<script>window.boot = 1;</script>"));
  assert.ok(shell.includes('<script type="module" src="/assets/index-abc.js"></script>'));
  // A shell without platform tags passes through unchanged.
  assert.equal(selfHostShell(shell), shell);
});
