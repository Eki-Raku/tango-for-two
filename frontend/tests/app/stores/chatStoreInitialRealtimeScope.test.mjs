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
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "chat initial scope test" },
});
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: "https://backend.example" }), {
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

test("same authenticated session keeps an in-flight history load while a new session clears it", async () => {
  const originalFetchHistory = chatApi.fetchHistory;
  let resolveHistory;
  chatApi.fetchHistory = () => new Promise((resolve) => {
    resolveHistory = resolve;
  });

  try {
    setStoredAuthTokens({ accessToken: "access-a", refreshToken: "refresh-a", sessionId: "session-a" });
    useAuthStore.setState({
      user: { user_id: "account-a", user_name: "账号 A" },
      accessToken: "access-a",
      refreshToken: "refresh-a",
      isAuthenticated: true,
      hydrated: true,
      status: "authenticated",
      error: null,
    });
    useChatStore.getState().setRealtimeEventScope(
      "https://backend.example",
      "account-a",
      "session-a",
    );
    const pending = useChatStore.getState().loadHistory(7, undefined, 3);
    useChatStore.getState().setRealtimeEventScope(
      "https://backend.example",
      "account-a",
      "session-a",
    );
    resolveHistory([
      {
        id: 41,
        role: "assistant",
        message: "persisted reply",
        timestamp: 1000,
        chapter_id: 3,
      },
    ]);

    const result = await pending;

    assert.deepEqual(result, { status: "fresh_success", latestHistoryId: 41 });
    assert.deepEqual(
      useChatStore.getState().messages.map(({ id, source }) => ({ id, source })),
      [{ id: "41", source: "history" }],
    );

    useChatStore.setState({
      unreadByRoleId: { 7: 2 },
      conversationScopeByRoleId: {
        7: { chapterId: 3, lineageId: "lineage-a", latestHistoryId: 41 },
      },
      draftByConversationKey: { "account-a:7:3": "private draft" },
    });
    useChatStore.getState().setRealtimeEventScope(
      "https://other-backend.example",
      "account-b",
      "session-b",
    );

    assert.deepEqual(useChatStore.getState().messages, []);
    assert.deepEqual(useChatStore.getState().unreadByRoleId, {});
    assert.deepEqual(useChatStore.getState().conversationScopeByRoleId, {});
    assert.deepEqual(useChatStore.getState().draftByConversationKey, {});
  } finally {
    chatApi.fetchHistory = originalFetchHistory;
  }
});
