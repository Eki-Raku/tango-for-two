import assert from "node:assert/strict";
import test from "node:test";

const CURRENT_BACKEND = "https://backend-b.game.example";
const TRUSTED_CREDENTIAL_STORAGE_KEY = "t2_trusted_credential";

class MemoryStorage {
  values = new Map();
  clear() { this.values.clear(); }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

globalThis.localStorage = new MemoryStorage();
globalThis.window = new EventTarget();
Object.assign(globalThis.window, {
  location: { protocol: "tauri:", hostname: "localhost" },
  __TAURI_INTERNALS__: {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
globalThis.document = {
  cookie: "",
  documentElement: {
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    dataset: {},
    style: { setProperty() {} },
  },
};
globalThis.CustomEvent = class CustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail;
  }
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "backend credential isolation test" },
});

const outbound = [];
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  if (target.endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: CURRENT_BACKEND }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  outbound.push({
    target,
    authorization: new Headers(init.headers).get("Authorization") || "",
    body: typeof init.body === "string" ? init.body : "",
  });
  if (target.endsWith("/api/auth/profile")) {
    return new Response(JSON.stringify({
      code: 200,
      data: { user_id: "account-from-backend-a", user_name: "不得认证" },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (target.endsWith("/api/auth/silent-login")) {
    return new Response(JSON.stringify({
      code: 200,
      data: {
        access_token: "unexpected-access",
        refresh_token: "unexpected-refresh",
        session_id: "unexpected-session",
        trusted_credential: "unexpected-rotated-credential",
        user: { user_id: "unexpected-account", user_name: "不得恢复" },
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  throw new Error(`unexpected outbound request: ${target}`);
};

const { AUTH_TOKEN_BLOB_STORAGE_KEY, getStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
const { getTrustedCredential, setTrustedCredential } = await import("../../../app/lib/device-identity.ts");
const { authApi } = await import("../../../app/lib/api.ts");
const { useAuthStore } = await import("../../../app/stores/authStore.ts");

function resetAuthState() {
  outbound.length = 0;
  useAuthStore.setState({
    user: null,
    accessToken: "",
    refreshToken: "",
    isAuthenticated: false,
    hydrated: false,
    status: "idle",
    error: null,
  });
}

test.beforeEach(() => {
  localStorage.clear();
  resetAuthState();
});

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.CustomEvent;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("cold hydrate discards a token blob missing its backend scope before backend B receives any A bearer or refresh", async () => {
  localStorage.setItem(AUTH_TOKEN_BLOB_STORAGE_KEY, JSON.stringify({
    version: 2,
    tokenVersion: 9,
    accessToken: "backend-a-access",
    refreshToken: "backend-a-refresh",
    sessionId: "backend-a-session",
  }));

  await useAuthStore.getState().hydrate();

  assert.deepEqual(outbound, []);
  assert.equal(localStorage.getItem(AUTH_TOKEN_BLOB_STORAGE_KEY), null);
  assert.deepEqual(getStoredAuthTokens(CURRENT_BACKEND), {
    accessToken: "",
    refreshToken: "",
    sessionId: "",
    tokenVersion: 0,
  });
  assert.equal(useAuthStore.getState().status, "anonymous");
});

test("cold hydrate discards an origin-less trusted credential before backend B silent-login", async () => {
  localStorage.setItem(TRUSTED_CREDENTIAL_STORAGE_KEY, "backend-a-trusted-credential");

  await useAuthStore.getState().hydrate();

  assert.deepEqual(outbound, []);
  assert.equal(localStorage.getItem(TRUSTED_CREDENTIAL_STORAGE_KEY), null);
  assert.equal(getTrustedCredential(CURRENT_BACKEND), "");
  assert.equal(useAuthStore.getState().status, "anonymous");
});

test("trusted credential storage is readable only for its normalized backend base path", () => {
  const backendA = "https://backend-a.game.example/service";
  const selector = "3c7012a0211e4134948d0aa9c35643be";
  setTrustedCredential(selector, backendA);

  assert.equal(getTrustedCredential("https://backend-a.game.example/service/"), selector);
  assert.equal(getTrustedCredential("https://backend-a.game.example/other"), "");
  assert.equal(getTrustedCredential(CURRENT_BACKEND), "");
  const stored = JSON.parse(localStorage.getItem("t2_trusted_session"));
  assert.equal(stored.selector, selector);
  assert.equal(stored.credential, undefined);
  assert.equal(stored.version, 2);
  assert.equal(stored.backendScope, "https://backend-a.game.example/service");
});

test("silent login sends a captured backend-A credential only to explicit backend A while runtime resolves B", async () => {
  const backendA = "https://backend-a.game.example/tenant-a";

  await authApi.silentLogin({
    device_id: "device-a",
    device_fingerprint: {},
    trusted_credential: "trusted-for-backend-a",
  }, backendA);

  assert.equal(outbound.length, 1);
  assert.equal(outbound[0].target, `${backendA}/api/auth/silent-login`);
  assert.match(outbound[0].body, /trusted-for-backend-a/);
});
