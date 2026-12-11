import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTH_SESSION_EXPIRED_EVENT,
  AuthRefreshTerminalError,
  SerialWebLocks,
  clearAuthSessionIfRequestTokensCurrent,
  clearStoredAuthTokens,
  getStoredAuthTokenSnapshot,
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

test("terminal refresh rejection clears credentials and emits expiry once", async () => {
  let expiredEvents = 0;
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, () => {
    expiredEvents += 1;
  });

  const result = await refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => {
      throw new AuthRefreshTerminalError("refresh rejected");
    },
  );

  assert.equal(result, "terminal-failure");
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "",
    refreshToken: "",
    sessionId: "",
    tokenVersion: 0,
  });
  assert.equal(expiredEvents, 1);
});

test("a failed request can observe a later trusted-session token replacement", async () => {
  const staleRequest = getStoredAuthTokens();
  const recoveryGeneration = getTrustedSessionRecoveryGeneration();
  const waitingForRecovery = waitForTrustedSessionReplacement(
    staleRequest,
    recoveryGeneration,
    250,
  );

  setStoredAuthTokens({
    accessToken: "trusted-recovery-access",
    refreshToken: "",
    sessionId: "trusted-recovery-session",
  }, TEST_BACKEND, {
    beforeChangeEvents: notifyTrustedSessionRecovered,
  });

  assert.equal(await waitingForRecovery, true);
});

test("an unmarked session replacement does not wait for a trusted recovery", async () => {
  const staleRequest = getStoredAuthTokens();
  const recoveryGeneration = getTrustedSessionRecoveryGeneration();
  const startedAt = performance.now();
  const waitingForRecovery = waitForTrustedSessionReplacement(
    staleRequest,
    recoveryGeneration,
    250,
  );

  setStoredAuthTokens({
    accessToken: "manual-login-access",
    refreshToken: "",
    sessionId: "manual-login-session",
  });

  assert.equal(await waitingForRecovery, false);
  assert.ok(performance.now() - startedAt < 100);
});

test("a stale request cannot clear a newer token pair from the same session", async () => {
  let expiredEvents = 0;
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, () => {
    expiredEvents += 1;
  });
  const staleRequest = getStoredAuthTokens();

  setStoredAuthTokens({
    accessToken: "rotated-access",
    refreshToken: "",
    sessionId: "session-v2",
  });

  const cleared = await clearAuthSessionIfRequestTokensCurrent(
    staleRequest,
    "stale-request-rejected",
  );

  assert.equal(cleared, false);
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "rotated-access",
    refreshToken: "",
    sessionId: "session-v2",
    tokenVersion: 2,
  });
  assert.equal(expiredEvents, 0);
});

test("conditional session clear holds the mutation lock across its final check and removal", async () => {
  const requestTokens = getStoredAuthTokens();
  let mutationLockHeld = false;
  let deferredLoginCommit = null;
  navigator.locks.request = async (name, _options, callback) => {
    if (name !== "t2-auth-session-write-v1") return callback();
    mutationLockHeld = true;
    try {
      return await callback();
    } finally {
      mutationLockHeld = false;
      deferredLoginCommit?.();
      deferredLoginCommit = null;
    }
  };
  const commitNewLogin = () => setStoredAuthTokens({
    accessToken: "new-login-access",
    refreshToken: "",
    sessionId: "new-login-session",
  });
  let interleaved = false;
  localStorage.onGet = (key) => {
    if (interleaved || key !== "t2_auth_session_v2") return;
    interleaved = true;
    localStorage.onGet = null;
    if (mutationLockHeld) deferredLoginCommit = commitNewLogin;
    else commitNewLogin();
  };

  await clearAuthSessionIfRequestTokensCurrent(
    requestTokens,
    "request-rejected",
    "https://api.game.test",
  );

  assert.equal(interleaved, true);
  assert.equal(getStoredAuthTokens().sessionId, "new-login-session");
});

test("an empty backend A refresh cannot clear backend B while waiting for the origin mutation lock", async () => {
  const backendA = "https://api.game.test/tenant-a";
  const backendB = "https://api.game.test/tenant-b";
  clearStoredAuthTokens();
  const locks = new SerialWebLocks();
  navigator.locks = locks;

  let markHolderStarted;
  const holderStarted = new Promise((resolve) => {
    markHolderStarted = resolve;
  });
  let releaseHolder;
  const holdMutationLock = new Promise((resolve) => {
    releaseHolder = resolve;
  });
  const backendBCommit = navigator.locks.request(
    "t2-auth-session-write-v1",
    { mode: "exclusive" },
    async () => {
      markHolderStarted();
      await holdMutationLock;
      setStoredAuthTokens({
        accessToken: "backend-b-access",
        refreshToken: "",
        sessionId: "backend-b-session",
      }, backendB);
    },
  );

  await holderStarted;
  const backendARefresh = refreshAccessTokenSingleFlight(backendA);
  await Promise.resolve();
  releaseHolder();
  await backendBCommit;

  assert.equal(await backendARefresh, "session-replaced");
  assert.deepEqual(getStoredAuthTokenSnapshot(), {
    accessToken: "backend-b-access",
    refreshToken: "",
    sessionId: "backend-b-session",
    tokenVersion: 1,
    backendScope: backendB,
  });
});

test("unknown v2 refresh outcome is transient and preserves the current token pair", async () => {
  let expiredEvents = 0;
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, () => {
    expiredEvents += 1;
  });

  const result = await refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => {
      throw new TypeError("network unavailable");
    },
  );

  assert.equal(result, "transient-failure");
  assert.equal(getStoredAuthTokens().accessToken, "expired-access");
  assert.equal(getStoredAuthTokens().refreshToken, "");
  assert.equal(expiredEvents, 0);
});

test("browser session without a session identifier never attempts a refresh", async () => {
  clearStoredAuthTokens();
  setStoredAuthTokens({ accessToken: "legacy-access", refreshToken: "", sessionId: "" });
  let requests = 0;

  const result = await refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => {
      requests += 1;
      throw new Error("unexpected refresh");
    },
  );

  assert.equal(result, "terminal-failure");
  assert.equal(requests, 0);
  assert.equal(getStoredAuthTokens().accessToken, "");
});

test("lock callback re-reads token version and reuses another tab's rotated pair", async () => {
  let calls = 0;
  navigator.locks.request = async (_name, _options, callback) => {
    setStoredAuthTokens({
      accessToken: "other-tab-access",
      refreshToken: "",
      sessionId: "session-v2",
    });
    return callback();
  };

  const result = await refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => {
      calls += 1;
      throw new Error("must not request with a stale refresh token");
    },
  );

  assert.equal(result, "refreshed");
  assert.equal(calls, 0);
  assert.equal(getStoredAuthTokens().refreshToken, "");
});

test("missing reliable cross-tab lock refreshes locally without clearing the session", async () => {
  navigator.locks = undefined;
  let calls = 0;

  const result = await refreshAccessTokenSingleFlight(
    "https://api.game.test",
    async () => {
      calls += 1;
      return {
        accessToken: "unexpected-access",
        refreshToken: "",
        sessionId: "session-v2",
      };
    },
  );

  assert.equal(result, "refreshed");
  assert.equal(calls, 1);
  assert.equal(getStoredAuthTokens().refreshToken, "");
});
