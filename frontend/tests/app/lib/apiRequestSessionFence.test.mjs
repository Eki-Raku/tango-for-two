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
  value: { language: "zh-CN", languages: ["zh-CN"], platform: "macOS", userAgent: "request session fence test" },
});

let businessFetches = 0;
globalThis.fetch = async (url) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: "https://api.game.example" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  businessFetches += 1;
  return new Response(JSON.stringify({ code: 200, data: null }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const { chatApi } = await import("../../../app/lib/api/chat.ts");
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

test("a mutation request fails closed before fetch when its initiating server session is no longer current", async () => {
  setStoredAuthTokens({ accessToken: "access-b", refreshToken: "refresh-b", sessionId: "session-b" });
  businessFetches = 0;

  await assert.rejects(
    request("/system/settings", {
      method: "POST",
      backendPath: "https://api.game.example",
      body: { provider_mapping: { account_a: { api_key: "secret-a" } } },
      expectedSessionId: "session-a",
    }),
    /session/i,
  );

  assert.equal(businessFetches, 0, "an A payload must never be sent with B's current credentials");
});

test("an explicitly session-bound request rejects an empty initiating session id", async () => {
  setStoredAuthTokens({ accessToken: "access-b", refreshToken: "refresh-b", sessionId: "session-b" });
  businessFetches = 0;

  await assert.rejects(
    request("/chat/send", {
      method: "POST",
      backendPath: "https://api.game.example",
      body: { role_id: 7, user_input: "unowned payload" },
      expectedSessionId: "",
    }),
    /session/i,
  );

  assert.equal(businessFetches, 0);
});

test("a same-origin token bound to another backend base path is never attached or fetched", async () => {
  setStoredAuthTokens(
    { accessToken: "tenant-a-access", refreshToken: "tenant-a-refresh", sessionId: "tenant-a-session" },
    "https://api.game.example/tenant-a",
  );
  businessFetches = 0;

  await assert.rejects(
    request("/chat/send", {
      method: "POST",
      backendPath: "https://api.game.example/tenant-b",
      body: { role_id: 7, user_input: "tenant A payload" },
    }),
    /session/i,
  );

  assert.equal(businessFetches, 0);
});

test("chat reads and writes forward the initiating session fence before any B request starts", async () => {
  setStoredAuthTokens({ accessToken: "access-b", refreshToken: "refresh-b", sessionId: "session-b" });
  businessFetches = 0;
  const requestScope = { expectedSessionId: "session-a" };

  const outcomes = await Promise.allSettled([
    chatApi.fetchHistory(7, undefined, undefined, 3, undefined, 20, requestScope),
    chatApi.sendMessage("角色", 7, "A message", undefined, 3, undefined, { ...requestScope, clientOperationId: "text-op" }),
    chatApi.sendSticker("角色", 7, 11, undefined, 3, { ...requestScope, clientOperationId: "sticker-op" }),
    chatApi.advanceReadCursor(7, 3, 41, undefined, requestScope),
    chatApi.deleteFailedMessage(7, 41, undefined, requestScope),
  ]);

  assert.equal(businessFetches, 0, "none of A's chat operations may start under B's credentials");
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected");
    assert.match(String(outcome.reason), /session/i);
  }
});

function deferredResponse() {
  let release;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const response = new Promise((resolve) => {
    release = resolve;
  });
  globalThis.fetch = async () => {
    businessFetches += 1;
    markStarted();
    return response;
  };
  return { started, release };
}

function successfulResponse(data) {
  return new Response(JSON.stringify({ code: 200, data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function setSession(sessionId, backendPath = "https://api.game.example") {
  setStoredAuthTokens({
    accessToken: `access-${sessionId}`,
    refreshToken: `refresh-${sessionId}`,
    sessionId,
  }, backendPath);
}

for (const transport of ["json", "form"]) {
  test(`${transport} cancellation remains cancellation before fetch, during fetch and while reading the body`, async () => {
    setSession("cancel-test");
    const invoke = (signal) => transport === "json"
      ? request("/fixture", { backendPath: "https://api.game.example", signal })
      : requestForm("/fixture", new FormData(), { backendPath: "https://api.game.example", signal });
    let calls = 0;
    globalThis.fetch = async () => { calls++; return successfulResponse(null); };
    const before = new AbortController(); before.abort();
    await assert.rejects(invoke(before.signal), { name: "AbortError" });
    assert.equal(calls, 0);

    const during = new AbortController();
    let started;
    let fetchSignal;
    const ready = new Promise(resolve => { started = resolve; });
    globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
      fetchSignal = options.signal;
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      started();
    });
    const pending = invoke(during.signal);
    await ready; during.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(fetchSignal.reason, during.signal.reason);

    const body = new AbortController();
    globalThis.fetch = async () => ({ headers: new Headers(), status: 200, ok: true,
      json: async () => { body.abort(); throw body.signal.reason; } });
    await assert.rejects(invoke(body.signal), { name: "AbortError" });
  });
}

test("read retries once, writes stay single-shot and success requires a data field", async () => {
  const backendPath = "https://api.game.example";
  setSession("read-retry", backendPath);
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return Response.json({ code: 503, data: null }, { status: 503 });
    return Response.json({ code: 200, data: null, trace_id: null });
  };
  assert.equal(await request("/fixture", { backendPath }), null);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(request("/fixture", { method: "POST", body: { write: true }, backendPath }), { httpStatus: 503 });
  assert.equal(calls, 1);
  globalThis.fetch = async () => Response.json({ code: 200, msg: "missing data" });
  await assert.rejects(request("/fixture", { backendPath }), { errorCode: "COMMON-9004" });
});

test("a deadline also cancels a read stalled after response headers", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const backendPath = "https://api.game.example";
  setSession("stall-response", backendPath);
  let fetchSignal;
  let bodyStarted;
  const ready = new Promise(resolve => { bodyStarted = resolve; });
  globalThis.fetch = async (_url, { signal }) => {
    fetchSignal = signal;
    return { headers: new Headers(), status: 200, ok: true, json: () => {
      bodyStarted();
      return new Promise(() => undefined);
    } };
  };
  const pending = request("/fixture", { backendPath });
  await ready;
  context.mock.timers.tick(15_000);
  await assert.rejects(pending, /请求超时/);
  assert.equal(fetchSignal.aborted, true);
});

test("request rejects a successful response that completes after its initiating session changes", async () => {
  const backendPath = "https://api.game.example";
  setSession("session-a", backendPath);
  businessFetches = 0;
  const deferred = deferredResponse();
  const pending = request("/system/settings", {
    backendPath,
    expectedSessionId: "session-a",
  });

  await deferred.started;
  setSession("session-b", backendPath);
  deferred.release(successfulResponse({ owner: "account-a" }));

  await assert.rejects(pending, /session/i);
  assert.equal(businessFetches, 1);
});

test("rawWorkshopFetch rejects a successful response that completes after its initiating session changes", async () => {
  const backendPath = "https://api.game.example";
  setSession("session-a", backendPath);
  businessFetches = 0;
  const deferred = deferredResponse();
  const pending = rawWorkshopFetch(
    "/character/workshop/create",
    { method: "POST", body: { name: "A draft" } },
    true,
    true,
    "session-a",
    backendPath,
  );

  await deferred.started;
  setSession("session-b", backendPath);
  deferred.release(successfulResponse({ status: "completed", owner: "account-a" }));

  await assert.rejects(pending, /session/i);
  assert.equal(businessFetches, 1);
});

test("requestForm rejects a successful response that completes after its initiating session changes", async () => {
  const backendPath = "https://api.game.example";
  setSession("session-a", backendPath);
  businessFetches = 0;
  const deferred = deferredResponse();
  const formData = new FormData();
  formData.append("avatar", new Blob(["account-a"]), "avatar.txt");
  const pending = requestForm("/auth/avatar", formData, {
    backendPath,
    expectedSessionId: "session-a",
  });

  await deferred.started;
  setSession("session-b", backendPath);
  deferred.release(successfulResponse({ avatar_url: "/uploads/account-a.png" }));

  await assert.rejects(pending, /session/i);
  assert.equal(businessFetches, 1);
});

for (const status of [413, 502]) {
  test(`requestForm reports HTML ${status} without mislabeling it as disconnection`, async () => {
    const backendPath = "https://api.game.example";
    setSession("session-a", backendPath);
    globalThis.fetch = async () => new Response("<html>proxy error</html>", { status });
    await assert.rejects(requestForm("/role/visual-reference", new FormData(), { backendPath }), error => {
      assert.equal(error.httpStatus, status);
      assert.equal(error.errorCode, `HTTP-${status}`);
      assert.doesNotMatch(error.userMessage, /无法连接/);
      if (status === 413) assert.match(error.userMessage, /压缩/);
      return true;
    });
  });
}
