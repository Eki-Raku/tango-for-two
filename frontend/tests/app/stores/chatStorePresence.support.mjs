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
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "chat presence store test" },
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

const {
  selectIsRoleTyping,
  useChatStore,
} = await import("../../../app/stores/chatStore.ts");

await loadRuntimeConfig();

const originalSendMessage = chatApi.sendMessage;

const originalSendSticker = chatApi.sendSticker;

const originalFetchHistory = chatApi.fetchHistory;

const originalDeleteFailedMessage = chatApi.deleteFailedMessage;

const originalStopReply = chatApi.stopReply;

const originalSendTyping = chatApi.sendTyping;

const originalFetchActiveReply = chatApi.fetchActiveReply;

let scopeSequence = 0;

let currentScopeSession = "";

function resetChatStore() {
  scopeSequence += 1;
  currentScopeSession = `presence-session-${scopeSequence}`;
  setStoredAuthTokens({
    accessToken: `access-${currentScopeSession}`,
    refreshToken: `refresh-${currentScopeSession}`,
    sessionId: currentScopeSession,
  });
  useAuthStore.setState({
    user: { user_id: "account-hydrated", user_name: "测试账号" },
    accessToken: `access-${currentScopeSession}`,
    refreshToken: `refresh-${currentScopeSession}`,
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  useChatStore.getState().setRealtimeEventScope(
    "https://backend.example",
    "account-hydrated",
    currentScopeSession,
  );
  useChatStore.setState({
    messages: [],
    hasMore: true,
    isBooting: false,
    loadedRoleId: null,
    requestedRoleId: null,
    loadedChapterId: null,
    requestedChapterId: null,
    refreshing: false,
    isSending: false,
    isAwaitingHumanizedReply: false,
    isLoadingMore: false,
    error: null,
    pendingReplyJobIds: [],
    typingJobIds: [],
    rolePresence: {
      kind: "available",
      label: "现在有空",
      source: "fallback",
      updatedAt: 0,
    },
    pageSize: 20,
  });
}

beforeEach(() => {
  resetChatStore();
});

afterEach(() => {
  chatApi.sendMessage = originalSendMessage;
  chatApi.sendSticker = originalSendSticker;
  chatApi.fetchHistory = originalFetchHistory;
  chatApi.deleteFailedMessage = originalDeleteFailedMessage;
  chatApi.stopReply = originalStopReply;
  chatApi.sendTyping = originalSendTyping;
  chatApi.fetchActiveReply = originalFetchActiveReply;
  resetChatStore();
});

after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

export { assert, after, afterEach, beforeEach, test, MemoryStorage, chatApi, setStoredAuthTokens, loadRuntimeConfig, useAuthStore, selectIsRoleTyping, useChatStore, originalSendMessage, originalSendSticker, originalFetchHistory, originalDeleteFailedMessage, originalStopReply, originalSendTyping, originalFetchActiveReply, scopeSequence, currentScopeSession, resetChatStore };
