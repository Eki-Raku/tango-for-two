import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { build } from "esbuild";
import { getStoredAuthTokens, clearStoredAuthTokens, setStoredAuthTokens } from "../../../app/lib/auth-tokens.ts";
import { fenceNativeGameSession, readNativeGameProfile, rememberNativeGameProfile, restoreNativeGameCredentials } from "../../../app/lib/native-game-auth.ts";
import { TauriIpcTransport } from "../../../app/lib/api/transport.ts";
import { isNativeGame } from "../../../app/lib/native-game-runtime.ts";
import { localRoleOperation, resolveLocalRoleRequest } from "../../../app/lib/api/local-role.ts";
import { localChatCall, localChatEventFrame, resolveLocalChatRequest } from "../../../app/lib/api/local-chat.ts";
import { nativeGamePermission } from "../../../app/features/access/nativeGameAccess.ts";
import { GUIDE_STEPS, guideRouteFor } from "../../../app/features/onboarding/guide-api.ts";

const backendScope = "https://game.test";
const identity = { backendScope, sessionId: "session-a", accountId: "a", generation: 1 };
const credentials = { ...identity, accessToken: "test-access", refreshToken: "test-refresh", credentialRevision: 1 };

test("Windows enables native game commands only inside Tauri", (t) => {
  globalThis.window = new EventTarget();
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "Windows NT 10.0", platform: "Win32" }));
  globalThis.isTauri = false;
  assert.equal(isNativeGame(), false);
  globalThis.isTauri = true;
  assert.equal(isNativeGame(), true);
});

test("official routes keep their service through queries and use the development origin only in a local development WebView", async t => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  globalThis.window = new EventTarget();
  t.after(() => { clearMocks(); delete globalThis.isTauri; delete globalThis.window; });
  const requested = [];
  mockIPC((command, args) => {
    assert.equal(command, "native_official_origin");
    requested.push(args.service);
    return `https://${args.service}.svc.example.test`;
  });
  const services = {
    messages: ["events", "notifications", "push"], gateway: ["model-gateway"],
    account: ["auth", "access", "account", "my", "personal-usage", "features"], game: ["game", "authorship"],
  };
  for (const dev of [false, true]) {
    const bundle = await build({ entryPoints: [root + "/app/lib/official-services.ts"], bundle: true,
      format: "esm", write: false, define: { "import.meta.env": JSON.stringify({ DEV: dev }) } });
    const { officialRequestOrigin } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
    for (const native of [true, false]) {
      globalThis.isTauri = native;
      for (const source of ["http://localhost:5173", "http://127.0.0.1:5173", "https://tauri.localhost", "http://example.test:5173", "https://localhost:5173", "https://example.test"]) {
        window.location = new URL(source);
        for (const [service, segments] of Object.entries(services)) {
          for (const segment of segments) {
            for (const suffix of ["", "/", "/list", "?page=2", "#view", "?path=/api/game/list", "/list?next=/api/account"]) {
              const viaDirectory = native && !(dev && ["http://localhost:5173", "http://127.0.0.1:5173"].includes(source));
              const expected = !native ? backendScope : viaDirectory ? `https://${service}.svc.example.test` : source;
              const calls = requested.length;
              const url = `/api/${segment}${suffix}`;
              assert.equal(await officialRequestOrigin(backendScope, url), expected, [dev, native, source, url].join(" "));
              assert.deepEqual(requested.slice(calls), viaDirectory ? [service] : []);
            }
          }
        }
      }
    }
  }
});

test("native local mode routes authenticated commerce and own account exports to the cloud", async (t) => {
  const frontendRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const bundle = await build({
    bundle: true,
    format: "esm",
    write: false,
    stdin: {
      resolveDir: frontendRoot,
      contents: `
        export { request } from "./app/lib/api/core";
        export { accountDataApi } from "./app/lib/api/account-data";
        export { setStoredAuthTokens, clearStoredAuthTokens } from "./app/lib/auth-tokens";
      `,
    },
  });
  const source = `${bundle.outputFiles[0].text}\n//# sourceURL=native-package-request-test.mjs`;
  const api = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  const storage = new Map();
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousFetch = globalThis.fetch;
  globalThis.window = new EventTarget();
  globalThis.isTauri = true;
  const accountOrigin = "https://new-account.svc.game.test";
  mockIPC((command, args) => {
    assert.equal(command, "native_official_origin");
    assert.equal(args.service, "account");
    return accountOrigin;
  });
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel" } });
  t.after(() => {
    api.clearStoredAuthTokens();
    clearMocks();
    globalThis.fetch = previousFetch;
    delete globalThis.isTauri;
    delete globalThis.window;
    delete globalThis.localStorage;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  });

  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, method: init.method, authorization: init.headers.Authorization,
      body: init.body && JSON.parse(init.body) });
    return Response.json({ code: 200, data: "received" });
  };
  api.setStoredAuthTokens(credentials, backendScope);
  const offers = "/my/package-offers";
  const preview = "/my/package-redemptions/preview";
  const confirm = "/my/package-redemptions";
  const previewBody = { code: "synthetic" };
  const confirmBody = { ...previewBody, confirmation_token: "preview-token" };

  assert.equal(await api.request(offers, { backendPath: backendScope }), "received");
  assert.equal(await api.request(preview, { backendPath: backendScope, method: "POST", body: previewBody }), "received");
  assert.equal(await api.request(confirm, { backendPath: backendScope, method: "POST", body: confirmBody }), "received");
  assert.deepEqual(requests, [
    { url: `${accountOrigin}/api${offers}`, method: "GET", authorization: "Bearer test-access", body: undefined },
    { url: `${accountOrigin}/api${preview}`, method: "POST", authorization: "Bearer test-access", body: previewBody },
    { url: `${accountOrigin}/api${confirm}`, method: "POST", authorization: "Bearer test-access", body: confirmBody },
  ]);

  requests.length = 0;
  const accountData = "/account/data";
  const exportPreview = { op: "export_data" };
  const exportConfirm = { confirmation_token: "export-token" };
  assert.equal(await api.request(accountData, { backendPath: backendScope }), "received");
  assert.equal(await api.request(`${accountData}/preview`, {
    backendPath: backendScope, method: "POST", body: exportPreview,
  }), "received");
  assert.equal(await api.request(`${accountData}/tasks/23/confirm`, {
    backendPath: backendScope, method: "POST", body: exportConfirm,
  }), "received");
  assert.equal(await api.accountDataApi.retry({ task_id: "23", op: "export_data" }, backendScope), "received");
  assert.deepEqual(requests, [
    { url: `${accountOrigin}/api${accountData}`, method: "GET", authorization: "Bearer test-access", body: undefined },
    { url: `${accountOrigin}/api${accountData}/preview`, method: "POST", authorization: "Bearer test-access", body: exportPreview },
    { url: `${accountOrigin}/api${accountData}/tasks/23/confirm`, method: "POST", authorization: "Bearer test-access", body: exportConfirm },
    { url: `${accountOrigin}/api${accountData}/tasks/23/retry`, method: "POST", authorization: "Bearer test-access", body: {} },
  ]);

  for (const [path, options] of [
    [offers, { method: "POST" }],
    [preview, { method: "GET" }],
    [`${confirm}/other`, { method: "POST" }],
    ["/admin/package-offers", { method: "GET" }],
    [preview, { method: "POST", skipAuth: true }],
    [accountData, { method: "GET", skipAuth: true }],
    [`${accountData}/preview`, { method: "POST", body: { op: "delete_account" } }],
    [`${accountData}/tasks/23/confirm`, { method: "POST", body: { ...exportConfirm, verification_code: "123456" } }],
    [`${accountData}/tasks/%2F23/confirm`, { method: "POST", body: exportConfirm }],
  ]) {
    await assert.rejects(api.request(path, { backendPath: backendScope, ...options }), /当前本机模式暂不支持此操作/);
  }
  await assert.rejects(api.accountDataApi.retry({ task_id: "23", op: "delete_account" }, backendScope), /当前本机模式暂不支持此操作/);
  api.clearStoredAuthTokens();
  await assert.rejects(api.request(offers, { backendPath: backendScope }), /当前本机模式暂不支持此操作/);
  assert.equal(requests.length, 4);
});

test("native verification retries once if Android installs the same session during verification", async (t) => {
  const storage = new Map();
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Android" } });
  globalThis.window = new EventTarget();
  globalThis.isTauri = true;
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  t.after(() => {
    clearStoredAuthTokens();
    clearMocks();
    delete globalThis.isTauri;
    delete globalThis.window;
    delete globalThis.localStorage;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  });

  const account = { ...identity, sessionId: "android-race" };
  const user = { account_status: "active", is_active: true, user_id: account.accountId, user_name: "Tester" };
  let generation = 0;
  let scope = null;
  let leaveDuringVerification = false;
  let switchAfterStatus = false;
  const attempts = [];
  mockIPC(async (command, args) => {
    if (command === "native_auth_status") {
      if (switchAfterStatus && generation === 1) {
        setStoredAuthTokens({ ...credentials, sessionId: "different-login" }, backendScope);
      }
      return { generation, scope };
    }
    assert.equal(command, "native_auth_synchronize");
    attempts.push(args.generation);
    assert.equal(args.credentials.backendScope, backendScope);
    assert.equal(args.credentials.sessionId, account.sessionId);
    if (args.generation === 0) {
      generation = 1;
      if (leaveDuringVerification) clearStoredAuthTokens();
      throw "native_session_replaced";
    }
    scope = account;
    return { generation, scope };
  });

  setStoredAuthTokens({ ...credentials, sessionId: account.sessionId }, backendScope);
  await rememberNativeGameProfile(backendScope, user);
  assert.deepEqual(attempts, [0, 1]);
  assert.equal((await readNativeGameProfile(backendScope, account.sessionId)).user_name, "Tester");

  scope = null;
  generation = 0;
  leaveDuringVerification = true;
  attempts.length = 0;
  await assert.rejects(rememberNativeGameProfile(backendScope, user), /native_session_replaced/);
  assert.deepEqual(attempts, [0]);

  setStoredAuthTokens({ ...credentials, sessionId: account.sessionId }, backendScope);
  generation = 0;
  leaveDuringVerification = false;
  switchAfterStatus = true;
  attempts.length = 0;
  await assert.rejects(rememberNativeGameProfile(backendScope, user), /native_session_replaced/);
  assert.deepEqual(attempts, [0]);
  assert.equal(getStoredAuthTokens(backendScope).sessionId, "different-login");
});

test("verified local mode allows account and role sticker operations while offline", () => {
  for (const permission of ["chat.stickers.view", "chat.stickers.manage", "roles.stickers.view", "roles.stickers.manage"]) {
    assert.equal(nativeGamePermission(permission, undefined, true), true);
    assert.equal(nativeGamePermission(permission, [], true), true);
    assert.equal(nativeGamePermission(permission, undefined), false);
    assert.equal(nativeGamePermission(permission, []), false);
  }
  assert.equal(nativeGamePermission("roles.manage", undefined, true), true);
  for (const permission of ["workshop.view", "workshop.generate"]) {
    assert.equal(nativeGamePermission(permission, undefined, true), true);
    assert.equal(nativeGamePermission(permission, [], true), true);
    assert.equal(nativeGamePermission(permission, undefined), false);
  }
  assert.equal(nativeGamePermission("platform.gateway.manage", ["platform.gateway.manage"], true), false);
  assert.deepEqual(resolveLocalRoleRequest("GET", "/user/stickers", undefined), {
    operation: "list_stickers", body: { role_id: null },
  });
  assert.deepEqual(resolveLocalRoleRequest("GET", "/role/9/stickers", undefined), {
    operation: "list_stickers", body: { role_id: 9 },
  });
});

test("first-run and replay guide destinations remain reachable in the native local game", () => {
  const firstRunRoute = guideRouteFor({ version: 2, status: "active", step: "name" }.step);
  const replayRoute = guideRouteFor("name");
  assert.equal(firstRunRoute, "/profile");
  assert.equal(replayRoute, "/profile");
  for (const pathname of [...GUIDE_STEPS.map(guideRouteFor), "/chat", "/tasks"]) {
  }
  assert.equal(nativeGamePermission("platform.gateway.manage", ["platform.gateway.manage"], true), false);
});

test("native access stays in memory and local reads are scoped to the initiating verified session", async (t) => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  globalThis.window = new EventTarget();
  globalThis.isTauri = true;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel" } });
  t.after(() => {
    clearStoredAuthTokens();
    clearMocks();
    delete globalThis.isTauri;
    delete globalThis.window;
    delete globalThis.localStorage;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  });

  let current = identity;
  let readReady = true;
  let read = async () => ({ code: 200, msg: "", data: [{ id: 1 }] });
  const calls = [];
  mockIPC(async (command, args) => {
    calls.push([command, args]);
    if (command === "native_auth_restore_credentials") return credentials;
    if (command === "native_auth_status") return { scope: current };
    if (command === "local_game_status") return { identity: current, readReady };
    if (command === "local_game_read") return read();
    if (command === "local_role_operation") return read();
    if (command === "local_chat_operation" || command === "local_chat_events_since") return read();
    assert.fail(`unexpected IPC: ${command}`);
  });

  await restoreNativeGameCredentials(backendScope);
  assert.equal(getStoredAuthTokens(backendScope).sessionId, identity.sessionId);
  assert.ok([...storage.values()].every(value => !/test-access|test-refresh/.test(value)));
  assert.equal((await readNativeGameProfile(backendScope, identity.sessionId)).user_id, identity.accountId);
  assert.equal(await readNativeGameProfile("https://other.test", identity.sessionId), null);

  const transport = new TauriIpcTransport(backendScope, identity.sessionId);
  const roleList = `${backendScope}/api/role/list`;
  assert.deepEqual((await (await transport.request(roleList)).json()).data, [{ id: 1 }]);
  assert.deepEqual(calls.find(([command]) => command === "local_game_read")[1], {
    method: "GET", path: "/role/list", body: null, expectedGeneration: 1,
    backendScope, sessionId: identity.sessionId, accountId: identity.accountId,
  });
  const history = `${backendScope}/api/chat/history`;
  const historyBody = { role_id: 9, before_id: 3, limit: 2 };
  await transport.request(history, { method: "POST", body: JSON.stringify(historyBody) });
  assert.deepEqual(calls.filter(([command]) => command === "local_game_read").at(-1)[1].body, historyBody);
  await assert.rejects(transport.request(`${backendScope}/api/chat/send`, { method: "POST" }), /unsupported/);
  await assert.rejects(transport.request("https://other.test/api/role/list"), /unsupported/);
  readReady = false;
  await assert.rejects(transport.request(roleList), /not ready/);
  readReady = true;

  const stickerOrder = resolveLocalRoleRequest("PUT", "/role/2/stickers/order", { sticker_ids: [9, 3] });
  assert.deepEqual(stickerOrder, { operation: "reorder_role_stickers", body: { role_id: 2, sticker_ids: [9, 3] } });
  assert.equal(resolveLocalRoleRequest("POST", "/role/archive", { role_id: 9 }), null);
  assert.equal(resolveLocalRoleRequest("POST", "/role/restore", { role_id: 9 }), null);
  assert.equal(resolveLocalRoleRequest("POST", "/chat/send", {}), null);
  await localRoleOperation(stickerOrder.operation, stickerOrder.body, backendScope, identity.sessionId);
  assert.deepEqual(calls.find(([command]) => command === "local_role_operation")[1], { ...stickerOrder, identity });

  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  read = () => {
    started.resolve();
    return response.promise;
  };
  const pending = transport.request(history, { method: "POST", body: JSON.stringify(historyBody) });
  await started.promise;
  current = { ...identity, accountId: "b", sessionId: "session-b", generation: 2 };
  response.resolve({ code: 200, msg: "", data: ["account-a-synthetic-row"] });
  await assert.rejects(pending, { name: "LocalGameSessionChangedError" });
  assert.equal(await readNativeGameProfile(backendScope, identity.sessionId), null);

  current = identity;
  const rendererRecall = { lineage_id: "previous-world", records: [{ id: 4, revision_id: "stale" }] };
  const body = { role_id: 9, user_input: "原文", client_operation_id: "stable-id", device_memory_recall: rendererRecall };
  const send = resolveLocalChatRequest("POST", "/chat/send", body);
  assert.deepEqual(send, { operation: "send", payload: { role_id: 9, user_input: "原文", client_operation_id: "stable-id" } });
  assert.equal(body.device_memory_recall, rendererRecall);
  assert.deepEqual(resolveLocalChatRequest("POST", "/chat/send", { ...body, retry_job_id: 5 }), {
    operation: "retry_reply", payload: { role_id: 9, user_input: "原文", client_operation_id: "stable-id", retry_job_id: 5 },
  });
  assert.deepEqual(resolveLocalChatRequest("GET", "/tasks?task_type=chat_reply&cursor=4"), { operation: "task_report", payload: { task_type: "chat_reply", cursor: "4" } });
  assert.deepEqual(resolveLocalChatRequest("POST", "/chat/history/search", { role_id: 9, query: "hi" }), { operation: "history_search", payload: { role_id: 9, query: "hi" } });
  assert.deepEqual(resolveLocalChatRequest("POST", "/chat/history/days", { role_id: 9, month: "2026-11" }), { operation: "history_days", payload: { role_id: 9, month: "2026-11" } });
  assert.equal(resolveLocalChatRequest("POST", "/chat/unsupported", {}), null);
  const eventsStart = Promise.withResolvers();
  const eventsResponse = Promise.withResolvers();
  read = () => { eventsStart.resolve(); return eventsResponse.promise; };
  const liveEvents = localChatCall({ events: { role_id: 9, chapter_id: 2, after_event_id: 3 } }, backendScope, identity.sessionId, undefined, identity);
  await eventsStart.promise;
  assert.deepEqual(calls.find(([command]) => command === "local_chat_events_since")[1], {
    payload: { role_id: 9, chapter_id: 2, after_event_id: 3 }, identity,
  });
  current = { ...identity, generation: 3 };
  eventsResponse.resolve([{ event_id: 4, event_type: "humanized_message", data: { role_id: 9, chapter_id: 2, lineage_id: "world" } }]);
  await assert.rejects(liveEvents, { name: "LocalGameSessionChangedError" });
  const committed = localChatEventFrame({ event_id: 4, event_type: "humanized_message", data: { history_id: 20 } }, identity.accountId);
  assert.equal(committed.event, "humanized_reply_part");
  assert.equal(JSON.parse(committed.data).account_id, identity.accountId);
  assert.equal(localChatEventFrame({ event_id: 4, event_type: "humanized_finished", data: { status: "uncertain" } }, identity.accountId).event, "humanized_reply_stopped");
  assert.equal(localChatEventFrame({ event_id: 5, event_type: "humanized_finished", data: { status: "completed", part_count: 0 } }, identity.accountId).event, "humanized_reply_silenced");
  assert.equal(localChatEventFrame({ event_id: 6, event_type: "humanized_finished", data: { status: "completed", part_count: 2 } }, identity.accountId), null);

  current = identity;
  const operationStarted = Promise.withResolvers();
  const operationResponse = Promise.withResolvers();
  read = () => {
    operationStarted.resolve();
    return operationResponse.promise;
  };
  const pendingOperation = localRoleOperation("role_config", { role_id: 9 }, backendScope, identity.sessionId);
  await operationStarted.promise;
  current = { ...identity, generation: 2 };
  operationResponse.resolve({ role_id: 9 });
  await assert.rejects(pendingOperation, { name: "LocalGameSessionChangedError" });

  current = identity;
  fenceNativeGameSession(identity);
  await assert.rejects(transport.request(roleList), { name: "LocalGameSessionChangedError" });
  assert.equal(await readNativeGameProfile(backendScope, identity.sessionId), null);
});

test("native capability cost references are read through the role-scoped command", () => {
  const roleId = 757880411858855;
  const path = `/proactive/cost-estimate?role_id=${roleId}`;
  assert.deepEqual(resolveLocalChatRequest("GET", path), {
    operation: "capability_cost_reference", payload: { role_id: roleId },
  });
  assert.equal(resolveLocalChatRequest("PUT", path, { role_id: roleId }), null);
});

test("resolveLocalChatRequest covers Wave 4 memory, diary, proactive feedback, and embedding task routes", () => {
  assert.deepEqual(
    resolveLocalChatRequest("POST", "/memory/forget-entry", { id: 12, role_id: 9 }),
    { operation: "forget_memory", payload: { id: 12, role_id: 9 } },
  );
  assert.equal(resolveLocalChatRequest("POST", "/memory/delete-entry", { id: 12 }), null);
  assert.deepEqual(
    resolveLocalChatRequest("GET", "/memory/diary/42", undefined),
    { operation: "read_diary_entry", payload: { id: 42 } },
  );
  assert.equal(resolveLocalChatRequest("GET", "/memory/diary/0", undefined), null);
  assert.deepEqual(
    resolveLocalChatRequest("POST", "/proactive/feedback", {
      role_id: 1,
      proactive_event_id: 9,
      chapter_id: 2,
      action: "less_like_this",
    }),
    {
      operation: "proactive_feedback",
      payload: { role_id: 1, proactive_event_id: 9, chapter_id: 2, action: "less_like_this" },
    },
  );
  assert.deepEqual(
    resolveLocalChatRequest("POST", "/tasks/embedding/emb-task-1/retry", undefined),
    { operation: "embedding_retry", payload: { task_id: "emb-task-1" } },
  );
  assert.deepEqual(
    resolveLocalChatRequest("GET", "/tasks/embedding/emb%2Dtask%2D1/memories?role_id=3&offset=10&limit=25", undefined),
    { operation: "embedding_memories", payload: { task_id: "emb-task-1", role_id: 3, offset: 10, limit: 25 } },
  );
  assert.equal(resolveLocalChatRequest("POST", "/tasks/embedding/bad%2Fid/retry", undefined), null);
  assert.equal(resolveLocalChatRequest("GET", "/tasks/embedding/bad%2Fid/memories?role_id=1", undefined), null);
});

test("role card, relationship and memory provenance paths retain their native operations and identifiers", () => {
  assert.deepEqual(resolveLocalRoleRequest("GET", "/role/19/card", undefined), {
    operation: "export_card", body: { role_id: 19 },
  });
  assert.deepEqual(resolveLocalRoleRequest("GET", "/character/19/bond", undefined), {
    operation: "relationship_overview", body: { role_id: 19 },
  });
  assert.deepEqual(resolveLocalRoleRequest("POST", "/relationship/cognition/audit/action%3A2/undo", { role_id: 19 }), {
    operation: "undo_cognition_action", body: { role_id: 19, action_id: "action:2" },
  });
  const provenance = "/memory/entry/57/provenance";
  assert.deepEqual(resolveLocalChatRequest("GET", `${provenance}?role_id=19`, undefined), {
    operation: "memory_provenance", payload: { id: 57, role_id: 19 },
  });
  const query = "role_id=19&lineage_id=world-2&revision_id=rev-3&limit=12&snapshot=sample";
  const payload = { id: 57, role_id: 19, lineage_id: "world-2", revision_id: "rev-3", limit: 12, snapshot: "sample" };
  assert.deepEqual(resolveLocalChatRequest("GET", `${provenance}/memories?${query}&after_index=2`, undefined), {
    operation: "memory_source_page", payload: { ...payload, after_index: 2 },
  });
  assert.deepEqual(resolveLocalChatRequest("GET", `${provenance}/messages?${query}&after_id=20`, undefined), {
    operation: "memory_source_messages", payload: { ...payload, after_id: 20 },
  });
  assert.equal(resolveLocalRoleRequest("POST", "/role/19/card", undefined), null);
  assert.equal(resolveLocalChatRequest("GET", "/memory/entry/0/provenance?role_id=19", undefined), null);
});

test("localRoleOperation and localChatCall wait briefly when readReady settles after login while rejecting incompatible session swaps immediately", async (t) => {
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "Macintosh", platform: "MacIntel" }));
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  };
  globalThis.window = new EventTarget();
  globalThis.isTauri = true;
  t.after(() => {
    clearStoredAuthTokens();
    clearMocks();
    delete globalThis.isTauri;
    delete globalThis.window;
    delete globalThis.localStorage;
  });

  const wave4Identity = { backendScope, sessionId: "session-wave4", accountId: "a-wave4", generation: 10 };
  const wave4Credentials = {
    ...wave4Identity,
    accessToken: "wave4-access",
    refreshToken: "wave4-refresh",
    credentialRevision: 1,
  };
  let statusPolls = 0;
  let statusHandler = () => {
    statusPolls += 1;
    if (statusPolls < 3) return { identity: null, readReady: false };
    return { identity: wave4Identity, readReady: true };
  };
  mockIPC((cmd) => {
    if (cmd === "native_auth_restore_credentials") return wave4Credentials;
    if (cmd === "native_auth_status") return { scope: wave4Identity };
    if (cmd === "local_game_status") return statusHandler();
    if (cmd === "local_role_operation") return { ok: true, source: "role" };
    if (cmd === "local_chat_operation") return { ok: true, source: "chat" };
    throw new Error(`unexpected command ${cmd}`);
  });

  await restoreNativeGameCredentials(backendScope);

  const roleResult = await localRoleOperation("role_config", { role_id: 1 }, backendScope, wave4Identity.sessionId);
  assert.deepEqual(roleResult, { ok: true, source: "role" });
  assert.ok(statusPolls >= 3);

  statusPolls = 0;
  const chatResult = await localChatCall({ operation: "unread_summary", payload: {} }, backendScope, wave4Identity.sessionId);
  assert.deepEqual(chatResult, { ok: true, source: "chat" });
  assert.ok(statusPolls >= 3);

  let conflictPolls = 0;
  statusHandler = () => {
    conflictPolls += 1;
    return { identity: { ...wave4Identity, sessionId: "session-other" }, readReady: false };
  };
  await assert.rejects(
    localChatCall({ operation: "unread_summary", payload: {} }, backendScope, wave4Identity.sessionId),
    { name: "LocalGameSessionChangedError" },
  );
  assert.equal(conflictPolls, 1);
});
