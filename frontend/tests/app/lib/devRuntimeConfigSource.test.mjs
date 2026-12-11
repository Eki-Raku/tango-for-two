import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const viteConfigSource = readFileSync(new URL("../../../vite.config.ts", import.meta.url), "utf8");

test("Vite development runtime config uses the shared single backend resolver", () => {
  assert.match(viteConfigSource, /from "\.\/scripts\/frontend-backend-config\.mjs"/);
  assert.match(viteConfigSource, /resolveFrontendBackendUrl\(\)/);
  assert.match(viteConfigSource, /process\.env\.VITE_T2_BROWSER_BACKEND_URL\s*\|\| loadEnv\("development", import\.meta\.dirname, "VITE_T2_"\)\.VITE_T2_BROWSER_BACKEND_URL\s*\|\| resolveFrontendBackendUrl\(\)/);
  assert.match(viteConfigSource, /target: resolveFrontendBackendUrl\(\)/);
  assert.doesNotMatch(viteConfigSource, /function loadFrontendBackendUrl\(\)/);
  assert.match(viteConfigSource, /configureServer\(server(?:\s*:\s*\w+)?\)\s*\{\s*server\.middlewares\.use\(/);
  assert.match(viteConfigSource, /\/t2-config\.json/);
  assert.match(viteConfigSource, /JSON\.stringify\(\{ backendPath \}\)/);
  assert.doesNotMatch(viteConfigSource, /124\.221\.222\.39/);
});

test("Vite prebundles React store dependencies before the login page hydrates", () => {
  assert.match(viteConfigSource, /optimizeDeps:\s*\{[\s\S]*?include:\s*\[[\s\S]*?["']react["'][\s\S]*?["']zustand["']/);
});
