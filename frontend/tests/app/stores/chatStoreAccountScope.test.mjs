import assert from "node:assert/strict";
import test from "node:test";

class MemoryStorage {
  values = new Map();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
  key(index) { return [...this.values.keys()][index] ?? null; }
}

const TEST_BACKEND = "https://api.game.example";
const storage = new MemoryStorage();
globalThis.localStorage = storage;
globalThis.window = new EventTarget();
Object.assign(globalThis.window, {
  localStorage: storage,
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
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "chat scope test" },
});
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: TEST_BACKEND }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response("{}", { status: 404 });
};

const { chatApi } = await import("../../../app/lib/api.ts");
const { setStoredAuthTokens } = await import("../../../app/lib/auth-tokens.ts");
const { useAuthStore } = await import("../../../app/stores/authStore.ts");
const { useChatStore } = await import("../../../app/stores/chatStore.ts");

const originalFetchHistory = chatApi.fetchHistory;
const originalSendMessage = chatApi.sendMessage;
const originalSendSticker = chatApi.sendSticker;
const originalAdvanceReadCursor = chatApi.advanceReadCursor;
const originalDeleteFailedMessage = chatApi.deleteFailedMessage;
let sessionSequence = 0;

function authenticate(accountId, sessionId) {
  setStoredAuthTokens({
    accessToken: `access-${sessionId}`,
    refreshToken: `refresh-${sessionId}`,
    sessionId,
  });
  useAuthStore.setState({
    user: { user_id: accountId, user_name: accountId },
    accessToken: `access-${sessionId}`,
    refreshToken: `refresh-${sessionId}`,
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
}

function resetChatState() {
  useChatStore.getState().clearMessages();
  useChatStore.setState({
    unreadByRoleId: {},
    conversationScopeByRoleId: {},
    draftByConversationKey: {},
    error: null,
  });
}

test.beforeEach(() => {
  sessionSequence += 1;
  storage.clear();
  const sessionId = `session-a-${sessionSequence}`;
  authenticate("account-a", sessionId);
  resetChatState();
  useChatStore.getState().setRealtimeEventScope(TEST_BACKEND, "account-a", sessionId);
});

test.afterEach(() => {
  chatApi.fetchHistory = originalFetchHistory;
  chatApi.sendMessage = originalSendMessage;
  chatApi.sendSticker = originalSendSticker;
  chatApi.advanceReadCursor = originalAdvanceReadCursor;
  chatApi.deleteFailedMessage = originalDeleteFailedMessage;
  resetChatState();
});

test.after(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("history and its cache cannot cross a new authenticated session", async () => {
  let resolveAccountA;
  chatApi.fetchHistory = () => new Promise((resolve) => { resolveAccountA = resolve; });

  const pendingAccountA = useChatStore.getState().loadHistory(7007, undefined, 3);
  const nextSessionId = `session-b-${sessionSequence}`;
  authenticate("account-a", nextSessionId);
  useChatStore.getState().setRealtimeEventScope(TEST_BACKEND, "account-a", nextSessionId);
  resolveAccountA([{ id: 41, role: "assistant", message: "账号 A 的旧回复", timestamp: 1000, chapter_id: 3 }]);

  assert.deepEqual(await pendingAccountA, { status: "superseded" });
  assert.deepEqual(useChatStore.getState().messages, []);

  let accountBFetches = 0;
  chatApi.fetchHistory = async () => {
    accountBFetches += 1;
    return [{ id: 41, role: "assistant", message: "新会话自己的回复", timestamp: 1001, chapter_id: 3 }];
  };
  await useChatStore.getState().loadHistory(7007, undefined, 3);

  assert.equal(accountBFetches, 1);
  assert.equal(useChatStore.getState().messages[0]?.content, "新会话自己的回复");
});

test("history fails closed while the authenticated account identity is temporarily absent", async () => {
  let resolveAccountA;
  chatApi.fetchHistory = () => new Promise((resolve) => { resolveAccountA = resolve; });

  const pendingAccountA = useChatStore.getState().loadHistory(7007, undefined, 3);
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    hydrated: false,
    status: "idle",
  });
  resolveAccountA([{ id: 43, role: "assistant", message: "不得在身份空窗放行", timestamp: 1002, chapter_id: 3 }]);

  assert.deepEqual(await pendingAccountA, { status: "superseded" });
  assert.deepEqual(useChatStore.getState().messages, []);
});

test("chat store operations bind every API call to the initiating server session", async () => {
  const expectedSessionId = `session-a-${sessionSequence}`;
  const observed = {};
  const acknowledgement = (messageId, jobId) => ({
    queued: true,
    user_message_id: messageId,
    job_id: jobId,
    chapter_id: 3,
    source_message_ids: [messageId],
  });

  chatApi.fetchHistory = async (...args) => {
    const scope = args[6];
    if (args[4] !== undefined) observed.reconcile = scope;
    else observed.load = scope;
    return [];
  };
  chatApi.sendMessage = async (...args) => {
    const scope = args[6];
    if (args[5]) {
      observed.retry = scope;
      return acknowledgement(43, 93);
    }
    observed.send = scope;
    return acknowledgement(41, 91);
  };
  chatApi.sendSticker = async (...args) => {
    observed.sticker = args[5];
    return { ...acknowledgement(42, 92), sticker_metadata: null };
  };
  chatApi.advanceReadCursor = async (...args) => {
    observed.cursor = args[4];
    return { role_id: 7007, chapter_id: 3, lineage_id: "lineage-a", last_read_history_id: 43 };
  };
  chatApi.deleteFailedMessage = async (...args) => {
    observed.delete = args[3];
    return { deleted: true, message_id: 44 };
  };

  await useChatStore.getState().loadHistory(7007, undefined, 3);
  await useChatStore.getState().sendMessage("角色", 7007, "普通消息", 3);
  await useChatStore.getState().sendSticker("角色", 7007, {
    id: 8,
    asset_url: "/sticker.webp",
    label: "贴纸",
    mime_type: "image/webp",
  }, 3);

  useChatStore.setState({
    isSending: false,
    requestedRoleId: 7007,
    requestedChapterId: 3,
    loadedRoleId: 7007,
    loadedChapterId: 3,
    conversationScopeByRoleId: {
      7007: { chapterId: 3, lineageId: "lineage-a", latestHistoryId: 43 },
    },
    messages: [{
      id: "43",
      role: "user",
      content: "重试消息",
      deliveryState: "failed",
      chapterId: 3,
      jobId: 83,
    }],
  });
  await useChatStore.getState().retryMessage(7007, "43", "角色", 3);
  await useChatStore.getState().advanceReadCursorAfterFreshHistory(7007, 3, 43);

  useChatStore.setState({
    isSending: false,
    requestedRoleId: 7007,
    requestedChapterId: 3,
    loadedRoleId: 7007,
    loadedChapterId: 3,
    messages: [{
      id: "44",
      role: "user",
      content: "删除消息",
      deliveryState: "failed",
      chapterId: 3,
    }],
  });
  await useChatStore.getState().deleteFailedMessage(7007, "44");

  useChatStore.setState({
    messages: [{ id: "45", role: "assistant", content: "已加载", deliveryState: "sent", chapterId: 3 }],
  });
  await useChatStore.getState().reconcileHistory(7007, 3);

  assert.deepEqual(Object.keys(observed).sort(), ["cursor", "delete", "load", "reconcile", "retry", "send", "sticker"]);
  for (const [operation, scope] of Object.entries(observed)) {
    assert.equal(scope?.expectedSessionId, expectedSessionId, `${operation} must keep A's initiating session id`);
  }
});

test("resume refreshes a loaded empty conversation without scanning old history", async () => {
  chatApi.fetchHistory = async () => [];
  await useChatStore.getState().loadHistory(7007, undefined, 3);
  let calls = 0;
  chatApi.fetchHistory = async (...args) => {
    calls += 1;
    assert.equal(args[0], 7007);
    assert.equal(args[3], 3);
    assert.equal(args[4], undefined);
    assert.equal(args[6].expectedSessionId, `session-a-${sessionSequence}`);
    return [{ id: 51, role: "assistant", message: "刚才发来的消息", timestamp: 1000, chapter_id: 3 }];
  };
  // Do not compete with an unfinished initial refresh.
  useChatStore.setState({ refreshing: true });
  await useChatStore.getState().reconcileHistory(7007, 3);
  assert.equal(calls, 0);
  useChatStore.setState({ refreshing: false });
  await useChatStore.getState().reconcileHistory(7007, 3);
  assert.equal(calls, 1);
  assert.deepEqual(useChatStore.getState().messages.map(message => message.id), ["51"]);
});

test("access-token rotation inside the same session keeps live chat messages", () => {
  const sessionId = `session-a-${sessionSequence}`;
  useChatStore.setState({
    messages: [{ id: "41", role: "assistant", content: "仍在当前会话", deliveryState: "sent" }],
  });

  setStoredAuthTokens({
    accessToken: "rotated-access",
    refreshToken: "rotated-refresh",
    sessionId,
  });

  assert.equal(useChatStore.getState().messages[0]?.content, "仍在当前会话");
});

for (const kind of ["sendMessage", "sendSticker"]) for (const rejected of [false, true]) {
  test(`old-session ${kind} ${rejected ? "failure" : "acknowledgement"} cannot unlock a new in-flight send`, async () => {
    const pending = [];
    chatApi.fetchHistory = async () => [];
    chatApi[kind] = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
    const send = () => kind === "sendMessage"
      ? useChatStore.getState().sendMessage("角色", 7007, "合成消息", 3)
      : useChatStore.getState().sendSticker("角色", 7007, { id: 8, asset_url: "/synthetic.webp", label: "合成贴纸", mime_type: "image/webp" }, 3);
    await useChatStore.getState().loadHistory(7007, undefined, 3);
    const oldSend = send();
    const nextSession = `session-new-send-${sessionSequence}`;
    authenticate("account-b", nextSession);
    useChatStore.getState().setRealtimeEventScope(TEST_BACKEND, "account-b", nextSession);
    await useChatStore.getState().loadHistory(7007, undefined, 3);
    const newSend = send();
    assert.equal(pending.length, 2);
    const newMessages = useChatStore.getState().messages;
    const ack = { role_id: 7007, chapter_id: 3, user_message_id: 51, job_id: 91, phase: "queued" };
    if (rejected) pending[0].reject(new Error("旧会话失败")); else pending[0].resolve(ack);
    await oldSend;
    assert.equal(useChatStore.getState().isSending, true, "新会话发送锁应保留");
    assert.equal(useChatStore.getState().messages, newMessages, "旧发送不能改写新消息");
    pending[1].resolve({ ...ack, user_message_id: 52, job_id: 92 });
    await newSend;
    assert.equal(useChatStore.getState().isSending, false);
    assert.equal(useChatStore.getState().messages[0].id, "52");
  });
}

test("an old-session delete success cannot remove the new session message with the same id", async () => {
  useChatStore.setState({
    requestedRoleId: 7007,
    requestedChapterId: 3,
    loadedRoleId: 7007,
    loadedChapterId: 3,
    messages: [{
      id: "41",
      role: "user",
      content: "账号 A 的失败消息",
      deliveryState: "failed",
      chapterId: 3,
    }],
  });
  let resolveDelete;
  chatApi.deleteFailedMessage = () => new Promise((resolve) => { resolveDelete = resolve; });

  const pendingDelete = useChatStore.getState().deleteFailedMessage(7007, "41");
  const nextSessionId = `session-b-delete-success-${sessionSequence}`;
  authenticate("account-b", nextSessionId);
  useChatStore.getState().setRealtimeEventScope(TEST_BACKEND, "account-b", nextSessionId);
  useChatStore.setState({
    requestedRoleId: 7007,
    requestedChapterId: 3,
    loadedRoleId: 7007,
    loadedChapterId: 3,
    messages: [{
      id: "41",
      role: "user",
      content: "账号 B 的失败消息",
      deliveryState: "failed",
      chapterId: 3,
    }],
  });
  resolveDelete();
  await pendingDelete;

  assert.equal(useChatStore.getState().messages[0]?.content, "账号 B 的失败消息");
  assert.equal(useChatStore.getState().error, null);
});

test("an old-session delete failure cannot set an error on the new session view", async () => {
  useChatStore.setState({
    requestedRoleId: 7007,
    requestedChapterId: 3,
    loadedRoleId: 7007,
    loadedChapterId: 3,
    messages: [{
      id: "42",
      role: "user",
      content: "账号 A 的失败消息",
      deliveryState: "failed",
      chapterId: 3,
    }],
  });
  let rejectDelete;
  chatApi.deleteFailedMessage = () => new Promise((_, reject) => { rejectDelete = reject; });

  const pendingDelete = useChatStore.getState().deleteFailedMessage(7007, "42");
  const nextSessionId = `session-b-delete-failure-${sessionSequence}`;
  authenticate("account-b", nextSessionId);
  useChatStore.getState().setRealtimeEventScope(TEST_BACKEND, "account-b", nextSessionId);
  useChatStore.setState({
    requestedRoleId: 7007,
    requestedChapterId: 3,
    loadedRoleId: 7007,
    loadedChapterId: 3,
    messages: [{
      id: "42",
      role: "user",
      content: "账号 B 仍正常",
      deliveryState: "failed",
      chapterId: 3,
    }],
    error: null,
  });
  rejectDelete(new Error("账号 A 的删除失败"));
  await pendingDelete;

  assert.equal(useChatStore.getState().messages[0]?.content, "账号 B 仍正常");
  assert.equal(useChatStore.getState().error, null);
});
