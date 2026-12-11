import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const backendPath = "https://auth-fixture.invalid";
const source = `
import { useAuthStore } from "~/stores/authStore";
const status = document.querySelector("output");
function render() {
  const current = useAuthStore.getState();
  status.textContent = current.status + ":" + (current.user?.user_id ?? "");
}
useAuthStore.subscribe(render);
render();
await useAuthStore.getState().hydrate();
`;

test("native cold start recovers through the protected bridge without WebView credential storage", { timeout: 30_000 }, async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "t2-native-trusted-restart-"));
  const server = await createServer({
    root, cacheDir, configFile: false, envDir: false, logLevel: "silent",
    resolve: { alias: { "~": join(root, "app") } },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{
      name: "native-trusted-restart",
      resolveId(id) { if (id === "/native-entry.js") return "\0t2-trusted-restart"; },
      load(id) { if (id === "\0t2-trusted-restart") return source; },
      configureServer(vite) {
        vite.middlewares.use("/t2-config.json", (_request, response) => {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ backendPath, buildProfile: "release", transportPolicy: "release-https-required" }));
        });
        vite.middlewares.use("/auth-fixture", (_request, response) => {
          response.setHeader("Content-Type", "text/html");
          response.end('<!doctype html><output></output><script type="module" src="/native-entry.js"></script>');
        });
      },
    }],
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });
    page.setDefaultTimeout(9000);
    const scope = { backendScope: backendPath, sessionId: "fixture-recovered", accountId: "fixture-account" };
    const user = { user_id: scope.accountId, user_name: "合成账号", account_status: "active", is_active: true };
    const accessToken = "fixture-access";
    const refreshToken = "fixture-refresh";
    const version = "a".repeat(32);
    const rotatedVersion = "b".repeat(32);
    let recovered = false;
    let calls = 0;
    const errors = [];
    const external = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.exposeFunction("fixtureInvoke", (command, args) => {
      if (command === "native_auth_restore_credentials") {
        return recovered ? { ...scope, generation: 1, credentialRevision: 1, accessToken, refreshToken } : null;
      }
      if (command === "native_auth_status" || command === "native_auth_synchronize") {
        return { generation: recovered ? 1 : 0, scope: recovered ? scope : null, trustedVersion: recovered ? rotatedVersion : version };
      }
      if (command === "native_auth_exchange") {
        assert.equal(args.backendScope, backendPath);
        assert.equal(args.action, "recover");
        assert.equal(args.input.trust_version, version);
        assert.equal(args.input.device_id, "fixture-device");
        assert.equal("trusted_credential" in args.input, false);
        calls += 1;
        recovered = true;
        return { httpStatus: 200, envelope: { code: 200, data: {
          access_token: accessToken, refresh_token: refreshToken, session_id: scope.sessionId,
          trusted_session: rotatedVersion, user,
        } } };
      }
      throw new Error(`Unexpected native command ${command}`);
    });
    await page.addInitScript(() => {
      if (!location.hostname) return;
      localStorage.setItem("t2_device_id", "fixture-device");
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = { invoke: window.fixtureInvoke };
    });
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === backendPath && url.pathname === "/api/auth/profile") {
        return route.fulfill({ json: { code: 200, data: user } });
      }
      external.push(url.pathname);
      return route.abort();
    });
    await page.goto(origin + "/auth-fixture");
    const authenticated = page.getByText("authenticated:fixture-account", { exact: true });
    await authenticated.waitFor().catch(async error => {
      throw new Error(JSON.stringify({ status: await page.locator("output").textContent(), errors, external, calls }), { cause: error });
    });
    await page.reload();
    await authenticated.waitFor();
    assert.equal(calls, 1);
    const stored = await page.evaluate(() => Object.entries(localStorage));
    assert.ok(stored.every(([key, value]) => !/^t2_(auth|trusted)/.test(key) && !value.includes("fixture-refresh")));
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
