import assert from "node:assert/strict";
import test from "node:test";

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

globalThis.localStorage = new MemoryStorage();
globalThis.window = new EventTarget();
Object.assign(globalThis.window, {
  location: { protocol: "https:", hostname: "app.game.example" },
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
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "credential snapshot test" },
});

let resolveRuntimeConfig;
let markRuntimeConfigStarted;
const runtimeConfigStarted = new Promise((resolve) => {
  markRuntimeConfigStarted = resolve;
});
const requests = [];

globalThis.fetch = async (url, init = {}) => {
  if (String(url).endsWith("/t2-config.json")) {
    markRuntimeConfigStarted();
    return new Promise((resolve) => {
      resolveRuntimeConfig = () => resolve(new Response(JSON.stringify({
        backendPath: "https://api.game.example",
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }));
    });
  }
  requests.push({ url: String(url), init });
  return new Response(JSON.stringify({ code: 200, data: {} }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const {
  rawWorkshopFetch,
  request,
  requestForm,
} = await import("../../../app/lib/api/core.ts");
const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("core requests capture the initiating credentials and fail closed if the session changes while config resolves", async () => {
  const backendPath = "https://api.game.example";
  setStoredAuthTokens(
    { accessToken: "access-a", refreshToken: "refresh-a", sessionId: "session-a" },
    backendPath,
  );
  const formData = new FormData();
  formData.append("avatar", new Blob(["a"]), "avatar.txt");

  const pending = Promise.allSettled([
    request("/chat/send", { method: "POST", body: { role_id: 7, user_input: "A payload" } }),
    requestForm("/auth/avatar", formData),
    rawWorkshopFetch("/character/workshop/create", { method: "POST", body: { name: "A draft" } }),
  ]);

  await runtimeConfigStarted;
  setStoredAuthTokens(
    { accessToken: "access-b", refreshToken: "refresh-b", sessionId: "session-b" },
    backendPath,
  );
  resolveRuntimeConfig();
  const outcomes = await pending;

  assert.equal(requests.length, 0);
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected");
    assert.match(String(outcome.reason), /session/i);
  }
});
