import assert from "node:assert/strict";
import test from "node:test";

import {
  authApi,
  rawWorkshopFetch,
  request,
  requestForm,
  roleApi,
} from "../../../app/lib/api.ts";
import { isApiError } from "../../../app/lib/api-error.ts";
import { roleCardApi } from "../../../app/lib/api/role-card.ts";
import { notifyTrustedSessionRecovered } from "../../../app/lib/auth-session.ts";
import {
  clearStoredAuthTokens,
  getStoredAuthTokens as getScopedStoredAuthTokens,
  setStoredAuthTokens as setScopedStoredAuthTokens,
} from "../../../app/lib/auth-tokens.ts";
import { setTrustedCredential as setScopedTrustedCredential } from "../../../app/lib/device-identity.ts";

const TEST_REMOTE_BACKEND = "https://api.game.example";
const getStoredAuthTokens = (backendPath = TEST_REMOTE_BACKEND) =>
  getScopedStoredAuthTokens(backendPath);
const setStoredAuthTokens = (tokens, backendPath = TEST_REMOTE_BACKEND, hooks = undefined) =>
  setScopedStoredAuthTokens({ sessionId: "initial-session", ...tokens }, backendPath, hooks);
const setTrustedCredential = (credential, backendPath = TEST_REMOTE_BACKEND) =>
  setScopedTrustedCredential(credential, backendPath);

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


function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}


function authRejectedResponse() {
  return jsonResponse({
    code: 401,
    msg: "登录状态无效，请重新登录",
    data: {
      error_code: "AUTH-1003",
      error_message: "登录状态无效，请重新登录",
    },
    trace_id: "trace-session-replaced",
  }, 401);
}


function installSessionReplacementRace(protectedSuffix, successData) {
  const calls = {
    protected: 0,
    refresh: 0,
    authHeaders: [],
  };
  globalThis.fetch = async (url, init = {}) => {
    const requestUrl = String(url);
    if (requestUrl.endsWith("/t2-config.json")) {
      return jsonResponse({ backendPath: TEST_REMOTE_BACKEND });
    }
    if (requestUrl.endsWith("/api/auth/refresh")) {
      calls.refresh += 1;
      clearStoredAuthTokens();
      setStoredAuthTokens({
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
    }
    if (requestUrl.endsWith(protectedSuffix)) {
      calls.protected += 1;
      calls.authHeaders.push(init.headers?.Authorization || "");
      if (calls.protected === 1) return authRejectedResponse();
      return jsonResponse({ code: 200, data: successData });
    }
    throw new Error(`unexpected request: ${requestUrl}`);
  };
  return calls;
}


function assertNewLoginPairIsPreserved() {
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
    tokenVersion: 1,
  });
}

function installTrustedRecoveryRace(protectedSuffix, successData) {
  const calls = {
    protected: 0,
    refresh: 0,
    authHeaders: [],
  };
  globalThis.fetch = async (url, init = {}) => {
    const requestUrl = String(url);
    if (requestUrl.endsWith("/t2-config.json")) {
      return jsonResponse({ backendPath: TEST_REMOTE_BACKEND });
    }
    if (requestUrl.endsWith("/api/auth/refresh")) {
      calls.refresh += 1;
      setTimeout(() => {
        setStoredAuthTokens({
          accessToken: "trusted-recovery-access",
          refreshToken: "",
          sessionId: "trusted-recovery-session",
        }, TEST_REMOTE_BACKEND, {
          beforeChangeEvents: notifyTrustedSessionRecovered,
        });
      }, 0);
      return authRejectedResponse();
    }
    if (requestUrl.endsWith(protectedSuffix)) {
      calls.protected += 1;
      calls.authHeaders.push(init.headers?.Authorization || "");
      if (calls.protected === 1) return authRejectedResponse();
      return jsonResponse({ code: 200, data: successData });
    }
    throw new Error(`unexpected request: ${requestUrl}`);
  };
  return calls;
}


function installPostRefreshTrustedRecoveryRace(protectedSuffix, successData) {
  const calls = {
    protected: 0,
    refresh: 0,
    authHeaders: [],
  };
  globalThis.fetch = async (url, init = {}) => {
    const requestUrl = String(url);
    if (requestUrl.endsWith("/t2-config.json")) {
      return jsonResponse({ backendPath: TEST_REMOTE_BACKEND });
    }
    if (requestUrl.endsWith("/api/auth/refresh")) {
      calls.refresh += 1;
      return jsonResponse({
        code: 200,
        data: {
          access_token: "refreshed-access",
          refresh_cookie: true,
          session_id: "initial-session",
        },
      });
    }
    if (requestUrl.endsWith(protectedSuffix)) {
      calls.protected += 1;
      calls.authHeaders.push(init.headers?.Authorization || "");
      if (calls.protected === 1) return authRejectedResponse();
      if (calls.protected === 2) {
        setTimeout(() => {
          setStoredAuthTokens({
            accessToken: "trusted-recovery-access",
            refreshToken: "",
            sessionId: "trusted-recovery-session",
          }, TEST_REMOTE_BACKEND, {
            beforeChangeEvents: notifyTrustedSessionRecovered,
          });
        }, 0);
        return authRejectedResponse();
      }
      return jsonResponse({ code: 200, data: successData });
    }
    throw new Error(`unexpected request: ${requestUrl}`);
  };
  return calls;
}


function installDeferredCrossSessionRetryRace(protectedSuffix, successData) {
  let releaseRejectedRequest;
  let markRejectedRequestStarted;
  const rejectedRequestStarted = new Promise((resolve) => {
    markRejectedRequestStarted = resolve;
  });
  const calls = {
    protected: 0,
    refresh: 0,
    authHeaders: [],
    refreshSessionIds: [],
  };
  globalThis.fetch = async (url, init = {}) => {
    const requestUrl = String(url);
    if (requestUrl.endsWith("/t2-config.json")) {
      return jsonResponse({ backendPath: TEST_REMOTE_BACKEND });
    }
    if (requestUrl.endsWith("/api/auth/refresh")) {
      calls.refresh += 1;
      calls.refreshSessionIds.push(getStoredAuthTokens().sessionId);
      return jsonResponse({
        code: 200,
        data: {
          access_token: "access-b-refreshed",
          refresh_cookie: true,
          session_id: "session-b",
        },
      });
    }
    if (requestUrl.endsWith(protectedSuffix)) {
      calls.protected += 1;
      calls.authHeaders.push(new Headers(init.headers).get("Authorization") || "");
      if (calls.protected === 1) {
        markRejectedRequestStarted();
        return new Promise((resolve) => {
          releaseRejectedRequest = () => resolve(authRejectedResponse());
        });
      }
      return jsonResponse({ code: 200, data: successData });
    }
    throw new Error(`unexpected request: ${requestUrl}`);
  };
  return {
    calls,
    rejectedRequestStarted,
    releaseRejectedRequest: () => releaseRejectedRequest(),
  };
}


async function switchSessionBeforeRejectedResponse(race) {
  await race.rejectedRequestStarted;
  setStoredAuthTokens({
    accessToken: "access-b",
    refreshToken: "",
    sessionId: "session-b",
  });
  race.releaseRejectedRequest();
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
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: async (_name, _options, callback) => callback(),
      },
    },
  });
  setStoredAuthTokens({
    accessToken: "legacy-access",
    refreshToken: "",
    sessionId: "initial-session",
  });
});


test.afterEach(() => {
  delete globalThis.fetch;
  delete globalThis.CustomEvent;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});


test("main request does not replay an old session failure under a new login session", async () => {
  const calls = installSessionReplacementRace("/api/auth/profile", {
    user_id: "wrongly-replayed-account",
  });

  await assert.rejects(
    () => authApi.profile(),
    (error) => isApiError(error) && error.errorCode === "AUTH-1003",
  );

  assert.equal(calls.refresh, 1);
  assert.equal(calls.protected, 1);
  assert.deepEqual(calls.authHeaders, ["Bearer legacy-access"]);
  assertNewLoginPairIsPreserved();
});

test("requests resolve under the configured backend, bypass cache, and report a connection failure", async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), cache: options.cache, authorization: options.headers.Authorization });
    throw new TypeError("connection refused");
  };
  await assert.rejects(
    request("/synthetic-connection", { backendPath: TEST_REMOTE_BACKEND }),
    (error) => isApiError(error) && error.errorCode === "COMMON-9004"
      && error.userMessage === "无法连接后端服务，请检查连接地址或稍后重试",
  );
  const expected = { url: TEST_REMOTE_BACKEND + "/api/synthetic-connection", cache: "no-store",
    authorization: "Bearer legacy-access" };
  assert.deepEqual(calls, [expected, expected]);
});

for (const mode of ["json", "workshop", "upload"]) {
  test(`${mode} retries an explicit authentication rejection once with the renewed credential`, async () => {
    const path = "/synthetic-reauthentication-check";
    const calls = [];
    let refreshes = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/api/auth/refresh")) {
        refreshes += 1;
        return jsonResponse({ code: 200, data: { access_token: "renewed", refresh_cookie: true, session_id: "initial-session" } });
      }
      if (String(url).endsWith(`/api${path}`)) {
        calls.push(init.headers.Authorization);
        return calls.length === 1 ? authRejectedResponse() : jsonResponse({ code: 200, data: "confirmed" });
      }
      throw new Error(`unexpected request: ${url}`);
    };
    const options = { backendPath: TEST_REMOTE_BACKEND, expectedSessionId: "initial-session" };
    const result = mode === "json" ? await request(path, options)
      : mode === "upload" ? await requestForm(path, new FormData(), options)
      : (await rawWorkshopFetch(path, { method: "POST" }, true, true, options.expectedSessionId, options.backendPath)).data;
    assert.equal(result, "confirmed");
    assert.deepEqual(calls, ["Bearer legacy-access", "Bearer renewed"]);
    assert.equal(refreshes, 1);
  });
}

for (const operation of ["import", "preview"]) {
  test(`role card ${operation} ${operation === "import" ? "does not replay" : "can replay"} after same-session token refresh`, async () => {
    setStoredAuthTokens({ accessToken: "old", refreshToken: "", sessionId: "card-session" });
    let submissions = 0;
    let refreshes = 0;
    globalThis.fetch = async url => {
      if (String(url).endsWith("/api/auth/refresh")) {
        refreshes += 1;
        return jsonResponse({ code: 200, data: { access_token: "new", refresh_cookie: true, session_id: "card-session" } });
      }
      if (String(url).endsWith(`/api/role/cards/${operation}`)) {
        submissions += 1;
        return submissions === 1 ? authRejectedResponse() : jsonResponse({ code: 200, data: { card_id: "card" } });
      }
      if (String(url).endsWith("/t2-config.json")) return jsonResponse({ backendPath: TEST_REMOTE_BACKEND });
      throw new Error(`unexpected request: ${url}`);
    };
    const file = new File(["{}"], "card.json", { type: "application/json" });
    const scope = { expectedSessionId: "card-session" };
    if (operation === "import") {
      await assert.rejects(roleCardApi.import(file, "copy", null, TEST_REMOTE_BACKEND, scope), error => isApiError(error) && error.httpStatus === 401);
    } else {
      assert.equal((await roleCardApi.preview(file, TEST_REMOTE_BACKEND, scope)).card_id, "card");
    }
    assert.equal(submissions, operation === "import" ? 1 : 2);
    assert.equal(refreshes, 1);
    assert.equal(getStoredAuthTokens().accessToken, "new");
    assert.equal(getStoredAuthTokens().sessionId, "card-session");
  });
}


test("avatar start retries once after the trusted-device recovery stores a new session", async () => {
  setTrustedCredential("fb458b8c84a8950232fb0fe815b2c21a");
  const calls = installTrustedRecoveryRace("/api/role/avatar/generate/start", {
    task_id: "avatar-recovered",
    role_id: 1716279044,
    status: "pending",
  });

  const task = await roleApi.startAvatarGeneration(1716279044);

  assert.equal(task.task_id, "avatar-recovered");
  assert.equal(calls.refresh, 1);
  assert.equal(calls.protected, 2);
  assert.deepEqual(calls.authHeaders, [
    "Bearer legacy-access",
    "Bearer trusted-recovery-access",
  ]);
});


test("avatar start replays after trusted recovery when the refreshed token is rejected", async () => {
  setTrustedCredential("fb458b8c84a8950232fb0fe815b2c21a");
  const calls = installPostRefreshTrustedRecoveryRace("/api/role/avatar/generate/start", {
    task_id: "avatar-recovered-after-refresh",
    role_id: 1716279044,
    status: "pending",
  });

  const task = await roleApi.startAvatarGeneration(1716279044);

  assert.equal(task.task_id, "avatar-recovered-after-refresh");
  assert.equal(calls.refresh, 1);
  assert.equal(calls.protected, 3);
  assert.deepEqual(calls.authHeaders, [
    "Bearer legacy-access",
    "Bearer refreshed-access",
    "Bearer trusted-recovery-access",
  ]);
});


test("avatar start does not replay under a manually replaced trusted session", async () => {
  setTrustedCredential("fb458b8c84a8950232fb0fe815b2c21a");
  const calls = {
    protected: 0,
    refresh: 0,
    authHeaders: [],
  };
  globalThis.fetch = async (url, init = {}) => {
    const requestUrl = String(url);
    if (requestUrl.endsWith("/t2-config.json")) {
      return jsonResponse({ backendPath: TEST_REMOTE_BACKEND });
    }
    if (requestUrl.endsWith("/api/auth/refresh")) {
      calls.refresh += 1;
      setTimeout(() => {
        setTrustedCredential("cd5ba4abd7a1aac0d9d35a1d16c21140");
        setStoredAuthTokens({
          accessToken: "new-login-access",
          refreshToken: "",
          sessionId: "new-login-session",
        });
      }, 0);
      return authRejectedResponse();
    }
    if (requestUrl.endsWith("/api/role/avatar/generate/start")) {
      calls.protected += 1;
      calls.authHeaders.push(init.headers?.Authorization || "");
      if (calls.protected === 1) return authRejectedResponse();
      return jsonResponse({
        code: 200,
        data: { task_id: "must-not-run-under-new-account" },
      });
    }
    throw new Error(`unexpected request: ${requestUrl}`);
  };

  await assert.rejects(
    () => roleApi.startAvatarGeneration(1716279044),
    (error) => isApiError(error) && error.errorCode === "AUTH-1003",
  );

  assert.equal(calls.refresh, 1);
  assert.equal(calls.protected, 1);
  assert.deepEqual(calls.authHeaders, ["Bearer legacy-access"]);
  assertNewLoginPairIsPreserved();
});


test("workshop request does not replay a old session failure under a new login session", async () => {
  const path = "/character/workshop/profile-candidates/start";
  const calls = installSessionReplacementRace(`/api${path}`, { status: "succeeded" });

  await assert.rejects(
    () => rawWorkshopFetch(path, { method: "POST", body: { name: "昔涟" } }),
    (error) => isApiError(error) && error.errorCode === "AUTH-1003",
  );

  assert.equal(calls.refresh, 1);
  assert.equal(calls.protected, 1);
  assertNewLoginPairIsPreserved();
});


test("form request does not replay a old session failure under a new login session", async () => {
  const calls = installSessionReplacementRace("/api/auth/avatar", {
    avatar_url: "/uploads/accounts/wrong.png",
  });

  await assert.rejects(
    () => authApi.uploadAvatar(new File(["avatar"], "avatar.png", { type: "image/png" })),
    (error) => isApiError(error) && error.errorCode === "AUTH-1003",
  );

  assert.equal(calls.refresh, 1);
  assert.equal(calls.protected, 1);
  assertNewLoginPairIsPreserved();
});


test("request does not refresh or replay an A payload after its deferred 401 crosses into session B", async () => {
  setStoredAuthTokens({ accessToken: "access-a", refreshToken: "", sessionId: "session-a" });
  const race = installDeferredCrossSessionRetryRace("/api/system/settings", { saved: true });

  const pending = request("/system/settings", {
    method: "POST",
    backendPath: TEST_REMOTE_BACKEND,
    body: { provider_mapping: { owner: "account-a" } },
  });
  await switchSessionBeforeRejectedResponse(race);

  await assert.rejects(pending, /session/i);
  assert.equal(race.calls.refresh, 0, "A's rejected request must not refresh B's session");
  assert.equal(race.calls.protected, 1, "A's payload must not replay under B");
  assert.deepEqual(race.calls.authHeaders, ["Bearer access-a"]);
});


test("rawWorkshopFetch does not refresh or replay an A draft after its deferred 401 crosses into session B", async () => {
  setStoredAuthTokens({ accessToken: "access-a", refreshToken: "", sessionId: "session-a" });
  const path = "/character/workshop/create";
  const race = installDeferredCrossSessionRetryRace(`/api${path}`, { status: "succeeded" });

  const pending = rawWorkshopFetch(path, {
    method: "POST",
    body: { name: "A draft" },
  });
  await switchSessionBeforeRejectedResponse(race);

  await assert.rejects(pending, /session/i);
  assert.equal(race.calls.refresh, 0, "A's rejected workshop request must not refresh B's session");
  assert.equal(race.calls.protected, 1, "A's workshop draft must not replay under B");
  assert.deepEqual(race.calls.authHeaders, ["Bearer access-a"]);
});


test("requestForm does not refresh or replay an A upload after its deferred 401 crosses into session B", async () => {
  setStoredAuthTokens({ accessToken: "access-a", refreshToken: "", sessionId: "session-a" });
  const race = installDeferredCrossSessionRetryRace("/api/auth/avatar", { avatar_url: "/uploads/accounts/a.png" });
  const formData = new FormData();
  formData.append("avatar", new Blob(["avatar-a"]), "avatar-a.png");

  const pending = requestForm("/auth/avatar", formData, { backendPath: TEST_REMOTE_BACKEND });
  await switchSessionBeforeRejectedResponse(race);

  await assert.rejects(pending, /session/i);
  assert.equal(race.calls.refresh, 0, "A's rejected form request must not refresh B's session");
  assert.equal(race.calls.protected, 1, "A's upload must not replay under B");
  assert.deepEqual(race.calls.authHeaders, ["Bearer access-a"]);
});
