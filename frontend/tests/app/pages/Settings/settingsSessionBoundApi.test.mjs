import assert from "node:assert/strict";
import test from "node:test";

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

const BACKEND = "https://api.game.example";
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
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "settings session API test" },
});

let businessFetches = 0;
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: BACKEND }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  businessFetches += 1;
  return new Response(JSON.stringify({ code: 200, data: {} }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const { systemApi } = await import("../../../../app/lib/api/system.ts");
const { setStoredAuthTokens } = await import("../../../../app/lib/auth-tokens.ts");

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("readiness operations fail closed before using a replacement session", async () => {
  setStoredAuthTokens({ accessToken: "access-b", refreshToken: "refresh-b", sessionId: "session-b" });
  businessFetches = 0;
  const requestScope = { expectedSessionId: "session-a" };

  const outcomes = await Promise.allSettled([
    systemApi.getOnboardingReadinessReport(BACKEND, requestScope),
  ]);

  assert.equal(businessFetches, 0, "A's Settings actions must not start with B's bearer token");
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected");
    assert.match(String(outcome.reason), /session/i);
  }
});
