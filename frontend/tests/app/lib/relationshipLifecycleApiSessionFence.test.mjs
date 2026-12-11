import assert from "node:assert/strict";
import test from "node:test";

import { setStoredAuthTokens } from "../../../app/lib/auth-tokens.ts";


const BACKEND = "https://relationship-lifecycle.example.test/api";


test("lifecycle preview and execute reject before business fetch under a replaced session", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  globalThis.window = {
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  let businessFetches = 0;
  globalThis.fetch = async () => {
    businessFetches += 1;
    throw new Error("business fetch must not start");
  };

  try {
    setStoredAuthTokens({
      accessToken: "access-session-b",
      refreshToken: "refresh-session-b",
      sessionId: "session-b",
      tokenVersion: 1,
    }, BACKEND);
    const { relationshipLifecycleApi } = await import("../../../app/lib/api/relationship-lifecycle.ts");
    const scope = { expectedSessionId: "session-a" };

    await assert.rejects(
      relationshipLifecycleApi.previewEndRomantic(23, scope, BACKEND),
      /session/i,
    );
    await assert.rejects(
      relationshipLifecycleApi.previewPauseProactive(23, scope, BACKEND),
      /session/i,
    );
    await assert.rejects(
      relationshipLifecycleApi.execute("31", "one-time-token", scope, BACKEND),
      /session/i,
    );
    assert.equal(businessFetches, 0);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
    globalThis.localStorage = originalLocalStorage;
  }
});


test("pause-proactive preview sends the fixed operation and role id", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  globalThis.window = {
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  let body = null;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body || "{}"));
    return new Response(JSON.stringify({
      code: 200,
      message: "ok",
      data: {
        task_id: "41",
        confirmation_token: "single-use-token",
        expires_at_ms: Date.now() + 60_000,
        op: "pause_proactive",
        role_id: 23,
        role_name: "昔涟",
        irreversible: false,
        impact_items: [],
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    setStoredAuthTokens({
      accessToken: "access-session-a",
      refreshToken: "refresh-session-a",
      sessionId: "session-a",
      tokenVersion: 1,
    }, BACKEND);
    const { relationshipLifecycleApi } = await import("../../../app/lib/api/relationship-lifecycle.ts");
    const preview = await relationshipLifecycleApi.previewPauseProactive(
      23,
      { expectedSessionId: "session-a" },
      BACKEND,
    );
    assert.equal(preview.op, "pause_proactive");
    assert.deepEqual(body, { op: "pause_proactive", role_id: 23 });
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
    globalThis.localStorage = originalLocalStorage;
  }
});
