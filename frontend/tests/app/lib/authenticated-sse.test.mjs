import assert from "node:assert/strict";
import test from "node:test";

import {
  connectAuthenticatedSse,
  consumeAuthenticatedSseOnce,
} from "../../../app/lib/authenticated-sse.ts";
import {
  clearStoredAuthTokens,
  getStoredAuthTokens,
  setStoredAuthTokens,
} from "../../../app/lib/auth-tokens.ts";

const TEST_BACKEND = "https://api.game.test";
const getTokens = () => getStoredAuthTokens(TEST_BACKEND);
const setTokens = (tokens) => setStoredAuthTokens({ sessionId: "initial-session", ...tokens }, TEST_BACKEND);

class MemoryStorage {
  #values = new Map();

  getItem(key) {
    return this.#values.get(key) ?? null;
  }

  setItem(key, value) {
    this.#values.set(key, String(value));
  }

  removeItem(key) {
    this.#values.delete(key);
  }
}

function streamResponse(chunks, init = {}) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), { status: 200, ...init });
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test.beforeEach(() => {
  globalThis.window = new EventTarget();
  globalThis.localStorage = new MemoryStorage();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: async (_name, _options, callback) => callback(),
      },
    },
  });
  clearStoredAuthTokens();
  setTokens({ accessToken: "access-one", refreshToken: "" });
});

test.afterEach(() => {
  delete globalThis.fetch;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("authenticated SSE sends bearer auth and parses events split across chunks", async () => {
  const requests = [];
  const events = [];

  await consumeAuthenticatedSseOnce({
    backendPath: "https://api.game.test",
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return streamResponse([
        ":connected\n\nid: 7\nevent: humanized_reply_",
        "part\ndata: {\"message\":\"hello\"}\n\n",
      ]);
    },
    onEvent: (event) => events.push(event),
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.game.test/api/events/stream");
  assert.equal(requests[0].init.headers.Authorization, "Bearer access-one");
  assert.deepEqual(events, [{
    id: "7",
    event: "humanized_reply_part",
    data: "{\"message\":\"hello\"}",
  }]);
});

test("authenticated SSE refreshes once after 401 and retries with the new access token", async () => {
  const authHeaders = [];
  let refreshCalls = 0;

  await consumeAuthenticatedSseOnce({
    backendPath: "https://api.game.test",
    fetchImpl: async (_url, init) => {
      authHeaders.push(init.headers.Authorization);
      if (authHeaders.length === 1) return new Response("unauthorized", { status: 401 });
      return streamResponse([":connected\n\n"]);
    },
    refresh: async () => {
      refreshCalls += 1;
      setTokens({ accessToken: "access-two", refreshToken: "" });
      return "refreshed";
    },
    onEvent: () => {},
  });

  assert.equal(refreshCalls, 1);
  assert.deepEqual(authHeaders, ["Bearer access-one", "Bearer access-two"]);
});

test("authenticated SSE stops the old request when refresh sees a different session", async () => {
  const authHeaders = [];

  await assert.rejects(
    () => consumeAuthenticatedSseOnce({
      backendPath: "https://api.game.test",
      fetchImpl: async (_url, init) => {
        authHeaders.push(init.headers.Authorization);
        return new Response("unauthorized", { status: 401 });
      },
      refresh: async () => {
        setTokens({
          accessToken: "new-login-access",
          refreshToken: "",
          sessionId: "new-login-session",
        });
        return "session-replaced";
      },
      onEvent: () => {},
    }),
    /SSE session was replaced/,
  );

  assert.deepEqual(authHeaders, ["Bearer access-one"]);
  assert.deepEqual(getTokens(), {
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
    tokenVersion: 2,
  });
});

test("authenticated SSE preserves a newer same-session token when its retry is stale", async () => {
  clearStoredAuthTokens();
  setTokens({
    accessToken: "access-one",
    refreshToken: "",
    sessionId: "session-v2",
  });
  let calls = 0;
  await assert.rejects(
    () => consumeAuthenticatedSseOnce({
      backendPath: "https://api.game.test",
      fetchImpl: async () => {
        calls += 1;
        if (calls === 2) {
          setTokens({
            accessToken: "access-three",
            refreshToken: "",
            sessionId: "session-v2",
          });
        }
        return new Response("unauthorized", { status: 401 });
      },
      refresh: async () => {
        setTokens({
          accessToken: "access-two",
          refreshToken: "",
          sessionId: "session-v2",
        });
        return "refreshed";
      },
      onEvent: () => {},
    }),
    /SSE access token was superseded while retrying/,
  );
  assert.deepEqual(getTokens(), {
    accessToken: "access-three",
    refreshToken: "",
    sessionId: "session-v2",
    tokenVersion: 3,
  });
});

test("authenticated SSE does not replay an old session request after a reset-version login", async () => {
  const authHeaders = [];
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/auth\/refresh$/);
    clearStoredAuthTokens();
    setTokens({
      accessToken: "new-login-access",
      refreshToken: "",
      sessionId: "new-login-session",
    });
    return jsonResponse({
      code: 200,
      data: {
        access_token: "legacy-adopted-access",
        refresh_cookie: true,
        session_id: "legacy-adopted-session",
      },
    });
  };

  await assert.rejects(
    () => consumeAuthenticatedSseOnce({
      backendPath: "https://api.game.test",
      fetchImpl: async (_url, init) => {
        authHeaders.push(init.headers.Authorization);
        return new Response("unauthorized", { status: 401 });
      },
      onEvent: () => {},
    }),
    /SSE session was replaced/,
  );

  assert.deepEqual(authHeaders, ["Bearer access-one"]);
  assert.deepEqual(getTokens(), {
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
    tokenVersion: 1,
  });
});

test("authenticated SSE reconnects after a clean stream end and close stops the loop", async () => {
  let fetchCalls = 0;
  let openCalls = 0;
  let connection;

  connection = connectAuthenticatedSse({
    backendPath: "https://api.game.test",
    fetchImpl: async () => {
      fetchCalls += 1;
      return streamResponse([":connected\n\n"]);
    },
    sleep: async () => {},
    onOpen: () => {
      openCalls += 1;
      if (openCalls === 2) connection.close();
    },
    onEvent: () => {},
  });

  await connection.done;
  assert.equal(fetchCalls, 2);
  assert.equal(openCalls, 2);
});

test("authenticated SSE abandons a silent connection through the existing reconnect path", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  let signal;
  let reconnects = 0;
  const connection = connectAuthenticatedSse({
    backendPath: TEST_BACKEND,
    fetchImpl: async (_url, init) => {
      signal = init.signal;
      return new Response(new ReadableStream({ start(controller) {
        signal.addEventListener("abort", () => controller.error(new Error("aborted")), { once: true });
      } }));
    },
    onEvent: () => {},
    onReconnecting: () => { reconnects += 1; connection.close(); },
  });
  await new Promise(setImmediate);
  t.mock.timers.tick(44_999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await connection.done;
  assert.equal(signal.aborted, true);
  assert.equal(reconnects, 1);
});

test("heartbeat bytes keep an SSE connection alive without adding requests", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  let stream;
  let signal;
  let requests = 0;
  let reconnects = 0;
  const connection = connectAuthenticatedSse({
    backendPath: TEST_BACKEND,
    fetchImpl: async (_url, init) => {
      requests += 1;
      signal = init.signal;
      return new Response(new ReadableStream({ start(controller) {
        stream = controller;
        signal.addEventListener("abort", () => controller.error(new Error("aborted")), { once: true });
      } }));
    },
    onEvent: () => assert.fail("heartbeat comments are not business events"),
    onReconnecting: () => { reconnects += 1; },
  });
  await new Promise(setImmediate);
  t.mock.timers.tick(30_000);
  stream.enqueue(new TextEncoder().encode(":keepalive 1\n\n"));
  await new Promise(setImmediate);
  t.mock.timers.tick(30_000);
  assert.equal(signal.aborted, false);
  connection.close();
  await connection.done;
  t.mock.timers.tick(60_000);
  assert.equal(requests, 1);
  assert.equal(reconnects, 0);
});

test("resuming after suspended timers aborts only the stale SSE request", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  let signal;
  let reconnects = 0;
  const connection = connectAuthenticatedSse({
    backendPath: TEST_BACKEND,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      signal = init.signal;
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
    onEvent: () => {},
    onReconnecting: () => { reconnects += 1; connection.close(); },
  });
  window.dispatchEvent(new Event("focus"));
  assert.equal(signal.aborted, false);
  t.mock.timers.setTime(46_001);
  window.dispatchEvent(new Event("focus"));
  await connection.done;
  assert.equal(signal.aborted, true);
  assert.equal(reconnects, 1);
});

test("foreground or recovered network wakes a pending SSE backoff and resets it", async () => {
  const waits = [];
  const connection = connectAuthenticatedSse({
    backendPath: TEST_BACKEND,
    fetchImpl: async () => new Response(null, { status: 503 }),
    onEvent: () => assert.fail("invalid stream cannot dispatch business events"),
    sleep: (delay, signal) => new Promise(resolve => {
      waits.push({ delay, resolve });
      signal.addEventListener("abort", resolve, { once: true });
    }),
  });
  try {
    await new Promise(setImmediate);
    assert.equal(waits[0].delay, 1000);
    waits[0].resolve();
    await new Promise(setImmediate);
    assert.equal(waits[1].delay, 2000);
    window.dispatchEvent(new Event("online"));
    await new Promise(setImmediate);
    assert.equal(waits[2].delay, 1000);
    waits[2].resolve();
    await new Promise(setImmediate);
    assert.equal(waits[3].delay, 2000);
    window.dispatchEvent(new Event("focus"));
    await new Promise(setImmediate);
    assert.equal(waits[4].delay, 1000);
  } finally { connection.close(); await connection.done; }
});
