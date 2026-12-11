import assert from "node:assert/strict";

import { after, afterEach, beforeEach, test } from "node:test";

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
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "chat cursor store test" },
});

globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: "https://chat-cursor.example" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ code: 404, data: null }), {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });
};

const { chatApi } = await import("../../../app/lib/api.ts");

const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");

const { loadRuntimeConfig } = await import("../../../app/lib/runtime-config.ts");

const { useAuthStore } = await import("../../../app/stores/authStore.ts");

const { useChatStore } = await import("../../../app/stores/chatStore.ts");

await loadRuntimeConfig();

const originalFetchHistory = chatApi.fetchHistory;

const originalAdvanceReadCursor = chatApi.advanceReadCursor;

let realtimeScopeSequence = 0;

beforeEach(() => {
  realtimeScopeSequence += 1;
  const accountId = `case-${realtimeScopeSequence}`;
  const sessionId = `session-${realtimeScopeSequence}`;
  setStoredAuthTokens({
    accessToken: `access-${sessionId}`,
    refreshToken: `refresh-${sessionId}`,
    sessionId,
  });
  useAuthStore.setState({
    user: { user_id: accountId, user_name: "测试账号" },
    accessToken: `access-${sessionId}`,
    refreshToken: `refresh-${sessionId}`,
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  useChatStore.getState().setRealtimeEventScope(
    "https://chat-cursor.example",
    accountId,
    sessionId,
  );
});

afterEach(() => {
  chatApi.fetchHistory = originalFetchHistory;
  chatApi.advanceReadCursor = originalAdvanceReadCursor;
  useChatStore.getState().clearMessages();
});

after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

export { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, useChatStore, originalFetchHistory, originalAdvanceReadCursor, realtimeScopeSequence };
