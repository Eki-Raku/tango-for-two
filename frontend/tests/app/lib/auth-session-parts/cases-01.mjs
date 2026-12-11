import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTH_SESSION_EXPIRED_EVENT,
  AuthRefreshTerminalError,
  clearAuthSessionIfRequestTokensCurrent,
  clearStoredAuthTokens,
  getStoredAuthTokens,
  getTrustedSessionRecoveryGeneration,
  installBrowserGlobals,
  notifyTrustedSessionRecovered,
  refreshAccessTokenSingleFlight,
  setStoredAuthTokens,
  waitForTrustedSessionReplacement,
  TEST_BACKEND,
} from "../auth-session.support.mjs";

test.beforeEach(() => {
  installBrowserGlobals();
  localStorage.onGet = null;
  clearStoredAuthTokens();
  setStoredAuthTokens({
    accessToken: "expired-access",
    refreshToken: "",
    sessionId: "session-v2",
  });
});

test.afterEach(() => {
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.navigator;
});

test("missing Web Locks uses the local single-flight path without clearing a valid session", async () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {},
  });
  const result = await refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => ({ accessToken: "next-access", refreshToken: "", sessionId: "session-v2" }),
  );
  assert.equal(result, "refreshed");
  assert.equal(getStoredAuthTokens().accessToken, "next-access");
});

test("transient refresh failure keeps the current authenticated session", async () => {
  const result = await refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => { throw new Error("network unavailable"); },
  );
  assert.equal(result, "transient-failure");
  assert.equal(getStoredAuthTokens().accessToken, "expired-access");
});

test("concurrent access failures share one refresh request", async () => {
  let calls = 0;
  let resolveRequest;
  const requestRefresh = () => {
    calls += 1;
    return new Promise((resolve) => {
      resolveRequest = resolve;
    });
  };

  const first = refreshAccessTokenSingleFlight("https://api.game.test", requestRefresh);
  const second = refreshAccessTokenSingleFlight("https://api.game.test", requestRefresh);
  assert.equal(calls, 1);

  resolveRequest({
    accessToken: "next-access",
    refreshToken: "",
    sessionId: "session-v2",
  });
  assert.deepEqual(await Promise.all([first, second]), ["refreshed", "refreshed"]);
  assert.equal(calls, 1);
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "next-access",
    refreshToken: "",
    sessionId: "session-v2",
    tokenVersion: 2,
  });
});

test("refresh single-flight does not join a different backend and session", async () => {
  const backendA = "https://api-a.game.test";
  const backendB = "https://api-b.game.test";
  setStoredAuthTokens({
    accessToken: "access-a",
    refreshToken: "",
    sessionId: "session-a",
  }, backendA);
  let resolveBackendA;
  let backendACalls = 0;
  let backendBCalls = 0;
  const refreshA = refreshAccessTokenSingleFlight(backendA, async () => {
    backendACalls += 1;
    return new Promise((resolve) => {
      resolveBackendA = resolve;
    });
  });

  setStoredAuthTokens({
    accessToken: "access-b",
    refreshToken: "",
    sessionId: "session-b",
  }, backendB);
  const refreshB = refreshAccessTokenSingleFlight(backendB, async () => {
    backendBCalls += 1;
    return {
      accessToken: "access-b-refreshed",
      refreshToken: "",
      sessionId: "session-b",
    };
  });
  resolveBackendA({
    accessToken: "access-a-refreshed",
    refreshToken: "",
    sessionId: "session-a",
  });

  assert.deepEqual(await Promise.all([refreshA, refreshB]), ["session-replaced", "refreshed"]);
  assert.equal(backendACalls, 1);
  assert.equal(backendBCalls, 1);
  assert.equal(getStoredAuthTokens(backendB).accessToken, "access-b-refreshed");
  assert.equal(getStoredAuthTokens(backendA).accessToken, "");
});

test("an in-flight old refresh response cannot overwrite a newer login session", async () => {
  let resolveRefresh;
  const pending = refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => new Promise((resolve) => {
      resolveRefresh = resolve;
    }),
  );
  setStoredAuthTokens({
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
  });

  resolveRefresh({
    accessToken: "stale-response-access",
    refreshToken: "",
    sessionId: "session-v2",
  });

  assert.equal(await pending, "session-replaced");
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
    tokenVersion: 2,
  });
});

test("refresh commit holds the session mutation lock across its final check and token write", async () => {
  let mutationLockHeld = false;
  let deferredLoginCommit = null;
  const lockNames = [];
  navigator.locks.request = async (name, _options, callback) => {
    lockNames.push(name);
    if (name !== "t2-auth-session-write-v1") return callback();
    assert.equal(mutationLockHeld, false);
    mutationLockHeld = true;
    try {
      return await callback();
    } finally {
      mutationLockHeld = false;
      deferredLoginCommit?.();
      deferredLoginCommit = null;
    }
  };

  let resolveRefresh;
  const pending = refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => new Promise((resolve) => {
      resolveRefresh = resolve;
    }),
  );
  await Promise.resolve();

  const commitNewLogin = () => {
    setStoredAuthTokens({
      accessToken: "new-login-access",
      refreshToken: "",
      sessionId: "new-login-session",
    });
  };
  let interleaved = false;
  localStorage.onGet = (key) => {
    if (interleaved || key !== "t2_auth_session_v2") return;
    interleaved = true;
    localStorage.onGet = null;
    if (mutationLockHeld) deferredLoginCommit = commitNewLogin;
    else commitNewLogin();
  };
  resolveRefresh({
    accessToken: "stale-response-access",
    refreshToken: "",
    sessionId: "session-v2",
  });

  await pending;

  assert.equal(interleaved, true);
  assert.equal(getStoredAuthTokens().sessionId, "new-login-session");
  assert.ok(lockNames.includes("t2-auth-session-write-v1"));
});

test("a late refresh result cannot replace a new login with the same storage version", async () => {
  clearStoredAuthTokens();
  setStoredAuthTokens({
    accessToken: "prior-access",
    refreshToken: "",
    sessionId: "prior-session",
  });
  let resolveRefresh;
  const pending = refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => new Promise((resolve) => {
      resolveRefresh = resolve;
    }),
  );

  clearStoredAuthTokens();
  setStoredAuthTokens({
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
  });
  resolveRefresh({
    accessToken: "legacy-adopted-access",
    refreshToken: "",
    sessionId: "legacy-adopted-session",
  });

  assert.equal(await pending, "session-replaced");
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
    tokenVersion: 1,
  });
});

test("an in-flight terminal refresh failure cannot clear a newer login session", async () => {
  let rejectRefresh;
  let expiredEvents = 0;
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, () => {
    expiredEvents += 1;
  });
  const pending = refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => new Promise((_resolve, reject) => {
      rejectRefresh = reject;
    }),
  );
  setStoredAuthTokens({
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
  });

  rejectRefresh(new AuthRefreshTerminalError("old refresh rejected"));

  assert.equal(await pending, "session-replaced");
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
    tokenVersion: 2,
  });
  assert.equal(expiredEvents, 0);
});

test("an in-flight refresh reuses a newer pair from the same v2 session", async () => {
  let rejectRefresh;
  const pending = refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => new Promise((_resolve, reject) => {
      rejectRefresh = reject;
    }),
  );
  setStoredAuthTokens({
    accessToken: "other-tab-access",
    refreshToken: "",
    sessionId: "session-v2",
  });

  rejectRefresh(new AuthRefreshTerminalError("old generation rejected"));

  assert.equal(await pending, "refreshed");
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "other-tab-access",
    refreshToken: "",
    sessionId: "session-v2",
    tokenVersion: 2,
  });
});
