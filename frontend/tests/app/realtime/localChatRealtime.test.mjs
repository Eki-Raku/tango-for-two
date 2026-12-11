import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { setStoredAuthTokens } from "../../../app/lib/auth-tokens.ts";
import { connectLocalChatRealtime } from "../../../app/realtime/localChatRealtime.ts";

test("native chat drains scoped local events on updates, visible resume, and failure recovery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  globalThis.window = Object.assign(new EventTarget(), { crypto: webcrypto });
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const identity = { backendScope: "https://fixture.invalid", sessionId: "fixture-session", accountId: "owner", generation: 4 };
  const queries = [], received = [];
  let failed = false, chat = [], proactive = [], opens = 0, retries = 0;
  mockIPC((command, args) => {
    if (command === "local_game_status") return { identity, readReady: true };
    assert.equal(command, "local_chat_events_since");
    assert.deepEqual(args.identity, identity);
    const query = structuredClone(args.payload);
    queries.push(query);
    if (query.tail) return { chat: 400, proactive: 90 };
    if (failed) throw new Error("暂时无法读取");
    return { chat: chat.filter(e => e.event_id > query.feed.chat).slice(0, 100),
      proactive: proactive.filter(e => e.event_id > query.feed.proactive).slice(0, 100) };
  }, { shouldMockEvents: true });
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  setStoredAuthTokens({ sessionId: identity.sessionId, accessToken: "synthetic" }, identity.backendScope);
  const event = (event_id, event_type, role_id) => ({ event_id, event_type, data: { role_id } });
  const tick = () => new Promise(setImmediate);
  const changed = generation => emit("t2-local-chat-updated", generation);
  const connection = connectLocalChatRealtime({ ...identity, backendPath: identity.backendScope,
    onEvent: frame => received.push(JSON.parse(frame.data).payload.role_id), onOpen: () => opens++,
    onReconnecting: () => retries++, onSharedMessagesChanged: () => assert.fail("no shared change") });
  try {
    await tick();
    assert.deepEqual(queries, [{ tail: true }, { feed: { chat: 400, proactive: 90 } }]);
    assert.equal(opens, 1);
    t.mock.timers.tick(4_999);
    await changed(3);
    await tick();
    assert.equal(queries.length, 2);

    chat = Array.from({ length: 101 }, (_, index) => event(401 + index, "humanized_message", 1 + index % 2));
    proactive = [event(91, "proactive_message", 3)];
    await changed(4);
    await tick();
    assert.equal(received.length, 102);
    assert.deepEqual(queries.at(-1), { feed: { chat: 500, proactive: 91 } });
    assert.deepEqual(new Set(received), new Set([1, 2, 3]));

    document.visibilityState = "hidden";
    failed = true;
    await changed(4);
    await tick();
    assert.equal(retries, 1);
    const afterFailure = queries.length;
    t.mock.timers.tick(30_000);
    await tick();
    assert.equal(queries.length, afterFailure);
    document.visibilityState = "visible";
    failed = false;
    window.dispatchEvent(new Event("focus"));
    await tick();
    assert.deepEqual(queries.at(-1), { feed: { chat: 501, proactive: 91 } });
    assert.equal(opens, 2);
    assert.equal(received.length, 102);
  } finally { connection.close(); await tick(); clearMocks(); }
});

test("a shared role change refreshes an open empty roster and cannot refresh a different session", async () => {
  globalThis.window = Object.assign(new EventTarget(), { crypto: webcrypto });
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const values = new Map();
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  let identity = { backendScope: "https://fixture.invalid", sessionId: "first-session", accountId: "first", generation: 8 };
  let refreshed = [], contents = [], contacts = [], opens = 0, historyRefreshes = 0;
  const contact = { roleId: 81, chapterId: 4, lineageId: "fixture", historyId: 92, body: "合成联系", expiresAt: 2_000_000_000 };
  const initialRosters = { first: [], second: [] };
  const tick = () => new Promise(setImmediate);
  const shared = (generation, rolesChanged, messagesChanged = false, contentRoles = [], notices = []) =>
    emit("t2-shared-game-updated", { generation, rolesChanged, messagesChanged, contentRoles, contacts: notices });
  mockIPC((command, args) => {
    if (command === "local_game_status") return { identity, readReady: true };
    assert.equal(command, "local_chat_events_since");
    assert.deepEqual(args.identity, identity);
    return args.payload.tail ? { chat: 0, proactive: 0 } : { chat: [], proactive: [] };
  }, { shouldMockEvents: true });
  const open = () => {
    const { accountId, sessionId, backendScope } = identity;
    setStoredAuthTokens({ sessionId, accessToken: "synthetic" }, backendScope);
    return connectLocalChatRealtime({ accountId, sessionId, backendPath: backendScope,
      onEvent() {}, onReconnecting() {}, onOpen() { opens++; },
      onSharedMessagesChanged() { historyRefreshes++; },
      onSharedRolesChanged() { refreshed.push([accountId, [...initialRosters[accountId]]]); },
      onSharedContentChanged(roleId) { contents.push([accountId, roleId]); },
      onSharedContact(value) { contacts.push([accountId, value]); },
    });
  };
  let connection = open();
  try {
    await tick();
    initialRosters.first.push("first shared role");
    await shared(8, true);
    assert.deepEqual(refreshed, [["first", []], ["first", ["first shared role"]]]);
    await shared(8, false, true, [81], [contact]);
    await tick();
    assert.deepEqual(contacts, [["first", contact]]);
    assert.equal(opens, 1);
    assert.equal(historyRefreshes, 1);
    assert.equal(refreshed.length, 2);
    assert.deepEqual(contents, [["first", 81]]);

    connection.close();
    await tick();
    identity = { ...identity, accountId: "second", sessionId: "second-session", generation: 9 };
    connection = open();
    await tick();
    await shared(8, true, false, [81], [contact]);
    assert.deepEqual(contacts, [["first", contact]]);
    assert.deepEqual(refreshed, [["first", []], ["first", ["first shared role"]], ["second", []]]);
    assert.deepEqual(contents, [["first", 81]]);
    initialRosters.second.push("second shared role");
    await shared(9, true, false, [92]);
    assert.deepEqual(refreshed.at(-1), ["second", ["second shared role"]]);
    assert.deepEqual(contents.at(-1), ["second", 92]);
  } finally { connection.close(); await tick(); clearMocks(); }
});

test("committed shared positions recover missing Tauri events while visible and on focus", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  globalThis.window = Object.assign(new EventTarget(), { crypto: webcrypto });
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const identity = { backendScope: "https://fixture.invalid", sessionId: "cursor-session", accountId: "owner", generation: 4 };
  setStoredAuthTokens({ sessionId: identity.sessionId, accessToken: "synthetic" }, identity.backendScope);
  let position = 61, opens = 0, reads = 0;
  const changes = [];
  const tick = () => new Promise(setImmediate);
  mockIPC((command, args) => {
    if (command === "local_game_status") return { identity, readReady: true };
    assert.equal(command, "local_chat_events_since");
    assert.deepEqual(args.identity, identity);
    if (args.payload.tail) return { chat: 0, proactive: 0 };
    reads++;
    return { chat: [], proactive: [], sharedPosition: position };
  }, { shouldMockEvents: true });
  const connection = connectLocalChatRealtime({ ...identity, backendPath: identity.backendScope,
    onEvent: () => assert.fail("shared messages bypass the local SSE-shaped event feed"),
    onOpen: () => opens++, onReconnecting: () => assert.fail("session stays connected"),
    onSharedMessagesChanged: () => changes.push(position) });
  try {
    await tick();
    assert.equal(opens, 1);
    assert.deepEqual(changes, []);
    position = 62;
    t.mock.timers.tick(5_000);
    await tick();
    assert.deepEqual(changes, [62]);
    t.mock.timers.tick(5_000);
    await tick();
    assert.deepEqual(changes, [62]);

    document.visibilityState = "hidden";
    position = 64;
    const beforeHide = reads;
    t.mock.timers.tick(5_000);
    await tick();
    assert.equal(reads, beforeHide);
    document.visibilityState = "visible";
    window.dispatchEvent(new Event("focus"));
    await tick();
    assert.deepEqual(changes, [62, 64]);
    assert.equal(opens, 1);
    connection.close();
    const beforeClose = reads;
    t.mock.timers.tick(5_000);
    await tick();
    assert.equal(reads, beforeClose);
  } finally { connection.close(); await tick(); clearMocks(); }
});
