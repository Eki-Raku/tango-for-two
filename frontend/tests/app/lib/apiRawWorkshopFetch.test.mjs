import assert from "node:assert/strict";
import test from "node:test";

import { rawWorkshopFetch } from "../../../app/lib/api.ts";
import { isApiError } from "../../../app/lib/api-error.ts";
import {
  clearStoredAuthTokens,
  getStoredAuthTokens,
  setStoredAuthTokens,
} from "../../../app/lib/auth-tokens.ts";

const TEST_REMOTE_BACKEND = "https://api.game.example";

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

test.beforeEach(() => {
  globalThis.window = new EventTarget();
  globalThis.window.location = { protocol: "http:", hostname: "localhost" };
  globalThis.document = {
    cookie: "",
    documentElement: {
      classList: { contains: () => false },
      dataset: {},
    },
  };
  globalThis.CustomEvent = class CustomEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init.detail;
    }
  };
  globalThis.localStorage = new MemoryStorage();
  clearStoredAuthTokens();
  setStoredAuthTokens(
    { accessToken: "expired-access", sessionId: "workshop-session" },
    TEST_REMOTE_BACKEND,
  );
});

test.afterEach(() => {
  delete globalThis.fetch;
  delete globalThis.CustomEvent;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
});

for (const mode of ["transport", "response"]) test(`workshop start ${mode} failure keeps submission unknown and never replays`, async () => {
  const requests = [], diagnostics = [];
  const oldWarn = console.warn;
  console.warn = (...args) => diagnostics.push(args);
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath: TEST_REMOTE_BACKEND }));
    requests.push({ path: new URL(url).pathname, method: init.method });
    if (mode === "transport") throw new TypeError("private transport detail and credential");
    return new Response("private upstream body", { status: 502, headers: { "X-Trace-Id": "trace-response" } });
  };
  try {
    await assert.rejects(() => rawWorkshopFetch("/character/workshop/profile-candidates/start", {
      method: "POST", body: { name: "合成角色", source_work: "合成作品", skip_search: true },
    }), error => {
      assert.ok(isApiError(error));
      assert.equal(error.requestStage, mode);
      assert.equal(error.httpStatus, mode === "response" ? 502 : 503);
      assert.match(error.userMessage, /“任务”中核对/);
      assert.match(error.userMessage, /避免重复生成/);
      assert.doesNotMatch(error.userMessage, /private|credential|无法连接后端/);
      if (mode === "response") assert.equal(error.traceId, "trace-response");
      return true;
    });
    assert.equal(requests.length, 1);
    assert.equal(diagnostics.length, 1);
    assert.doesNotMatch(JSON.stringify(diagnostics), /private|expired-access|Authorization|合成角色/);
  } finally { console.warn = oldWarn; }
});

test("rawWorkshopFetch rejects outer auth errors instead of resolving a missing workshop envelope", async () => {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("/t2-config.json")) {
      return new Response(JSON.stringify({ backendPath: TEST_REMOTE_BACKEND }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      code: 401,
      msg: "登录状态无效，请重新登录",
      data: {
        error_code: "AUTH-1003",
        error_message: "登录状态无效，请重新登录",
      },
      trace_id: "trace-auth",
    }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  };

  await assert.rejects(
    () => rawWorkshopFetch("/character/workshop/profile-candidates/start", {
      method: "POST",
      body: { name: "昔涟", source_work: "崩坏·星穹铁道", immersion: true },
    }),
    (error) => {
      assert.ok(isApiError(error));
      assert.equal(error.errorCode, "AUTH-1003");
      assert.equal(error.userMessage, "登录状态无效，请重新登录");
      assert.equal(error.traceId, "trace-auth");
      return true;
    },
  );

  assert.deepEqual(requests.filter(({ url }) => !url.endsWith("/t2-config.json")).map(({ url }) => new URL(url).pathname),
    ["/api/character/workshop/profile-candidates/start", "/api/auth/refresh"]);
});

test("a stale workshop retry preserves a newer same-session credential pair", async () => {
  clearStoredAuthTokens();
  setStoredAuthTokens({
    accessToken: "access-one",
    refreshToken: "refresh-one",
    sessionId: "session-v2",
  }, TEST_REMOTE_BACKEND);
  const requests = [];
  let workshopAttempts = 0;
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    requests.push({ target, authorization: init.headers?.Authorization || "" });
    if (target.endsWith("/t2-config.json")) {
      return new Response(JSON.stringify({ backendPath: TEST_REMOTE_BACKEND }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (target.endsWith("/api/auth/refresh")) {
      return new Response(JSON.stringify({
        code: 200,
        data: {
          access_token: "access-two",
          refresh_cookie: true,
          session_id: "session-v2",
        },
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    workshopAttempts += 1;
    if (workshopAttempts === 2) {
      // A different in-flight request refreshes this same session after this
      // retry has already captured its Authorization header.
      setStoredAuthTokens({
        accessToken: "access-three",
        refreshToken: "refresh-three",
        sessionId: "session-v2",
      }, TEST_REMOTE_BACKEND);
    }
    return new Response(JSON.stringify({
      code: 401,
      msg: "登录状态无效，请重新登录",
      data: { error_code: "AUTH-1003", error_message: "登录状态无效，请重新登录" },
    }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  };

  await assert.rejects(
    () => rawWorkshopFetch("/character/workshop/create", {
      method: "POST",
      body: { name: "雷电将军" },
    }),
    (error) => isApiError(error) && error.errorCode === "AUTH-1003",
  );

  assert.deepEqual(getStoredAuthTokens(TEST_REMOTE_BACKEND), {
    accessToken: "access-three",
    refreshToken: "",
    sessionId: "session-v2",
    tokenVersion: 3,
  });
  assert.deepEqual(
    requests.filter(({ target }) => target.endsWith("/api/character/workshop/create")).map(({ authorization }) => authorization),
    ["Bearer access-one", "Bearer access-two"],
  );
});
