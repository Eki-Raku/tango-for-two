import { assert, test, MemoryStorage, nativeFetch, bootstrapFetch, clearAuthSession, refreshAccessTokenSingleFlight, authApi, roleApi, ApiError, getTrustedCredential, setTrustedCredential, getStoredAuthTokens, setStoredAuthTokens, applyExternalAuthStorageChange, useAuthStore, originalLogout, originalLogin, originalSilentLogin, originalProfile, originalFetch } from "../authStoreTrustedCredential.support.mjs";

test("a cross-tab replacement session wins over an older pending silent-login success", async () => {
  setTrustedCredential("9a924bf292ddca44dc10341e38e8d1a8");
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  let resolveAccountARecovery;
  const accountARecovery = new Promise((resolve) => {
    resolveAccountARecovery = resolve;
  });
  authApi.silentLogin = async () => {
    markStarted();
    return accountARecovery;
  };
  authApi.profile = async () => ({
    user_id: "account-b",
    user_name: "账号 B",
  });

  const pendingAccountARecovery = useAuthStore.getState().silentLogin();
  await started;

  const previousBlob = localStorage.getItem("t2_auth_session_v2");
  setTrustedCredential("3987efe60186a9772f963bb1cf8fc96d");
  setStoredAuthTokens({
    accessToken: "access-account-b",
    refreshToken: "",
    sessionId: "session-account-b",
  });
  const replacementBlob = localStorage.getItem("t2_auth_session_v2");
  await applyExternalAuthStorageChange(previousBlob, replacementBlob);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (useAuthStore.getState().user?.user_id === "account-b") break;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");

  resolveAccountARecovery({
    access_token: "stale-access-account-a",
    refresh_cookie: true,
    session_id: "stale-session-account-a",
    trusted_session: "fcc95fdc39cb6fe4ea7a2126060868f4",
    user: { user_id: "account-a", user_name: "账号 A" },
  });

  assert.equal(await pendingAccountARecovery, false);
  assert.equal(getStoredAuthTokens().sessionId, "session-account-b");
  assert.equal(getTrustedCredential(), "3987efe60186a9772f963bb1cf8fc96d");
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.equal(useAuthStore.getState().status, "authenticated");
});

test("a session writer cannot commit between silent-login's final intent check and token write", async () => {
  setTrustedCredential("9a924bf292ddca44dc10341e38e8d1a8");
  let resolveAccountARecovery;
  const accountARecovery = new Promise((resolve) => {
    resolveAccountARecovery = resolve;
  });
  authApi.silentLogin = () => accountARecovery;

  let mutationLockHeld = false;
  let deferredAccountBCommit = null;
  const lockNames = [];
  navigator.locks = {
    request: async (name, _options, callback) => {
      lockNames.push(name);
      assert.equal(mutationLockHeld, false, "the injected exclusive lock must not overlap itself");
      mutationLockHeld = true;
      try {
        return await callback();
      } finally {
        mutationLockHeld = false;
        deferredAccountBCommit?.();
        deferredAccountBCommit = null;
      }
    },
  };

  const commitAccountB = () => {
    setTrustedCredential("3987efe60186a9772f963bb1cf8fc96d");
    setStoredAuthTokens({
      accessToken: "access-account-b",
      refreshToken: "",
      sessionId: "session-account-b",
    });
    useAuthStore.setState({
      user: { user_id: "account-b", user_name: "账号 B" },
      accessToken: "access-account-b",
      refreshToken: "",
      isAuthenticated: true,
      hydrated: true,
      status: "authenticated",
      error: null,
    });
  };

  const pendingAccountARecovery = useAuthStore.getState().silentLogin();
  await Promise.resolve();
  let interleaved = false;
  localStorage.onGet = (key) => {
    if (interleaved || key !== "t2_auth_session_v2") return;
    interleaved = true;
    localStorage.onGet = null;
    if (mutationLockHeld) {
      deferredAccountBCommit = commitAccountB;
    } else {
      commitAccountB();
    }
  };
  resolveAccountARecovery({
    access_token: "stale-access-account-a",
    refresh_cookie: true,
    session_id: "stale-session-account-a",
    trusted_session: "fcc95fdc39cb6fe4ea7a2126060868f4",
    user: { user_id: "account-a", user_name: "账号 A" },
  });

  await pendingAccountARecovery;

  assert.equal(interleaved, true, "the test must enter the check-to-commit window");
  assert.equal(getStoredAuthTokens().sessionId, "session-account-b");
  assert.equal(getTrustedCredential(), "3987efe60186a9772f963bb1cf8fc96d");
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.ok(
    lockNames.includes("t2-auth-session-write-v1"),
    "the silent-login commit must use the origin-wide session mutation lock",
  );
});

test("a trusted-credential replacement invalidates its pending silent-login intent", async () => {
  setTrustedCredential("a43c88b592d41b122b6a9dcaf3e637da");
  let resolveRecovery;
  const recoveryResponse = new Promise((resolve) => {
    resolveRecovery = resolve;
  });
  authApi.silentLogin = () => recoveryResponse;

  const pendingRecovery = useAuthStore.getState().silentLogin();
  await Promise.resolve();
  setTrustedCredential("cc6b7baeb70e53cc14b593996e99af7a");
  resolveRecovery({
    access_token: "stale-access",
    refresh_cookie: true,
    session_id: "stale-session",
    trusted_session: "e22c9e30f966fcf928f40b328b81ada4",
    user: { user_id: "stale-account", user_name: "旧账号" },
  });

  assert.equal(await pendingRecovery, false);
  assert.equal(getStoredAuthTokens().sessionId, "");
  assert.equal(getTrustedCredential(), "cc6b7baeb70e53cc14b593996e99af7a");
  assert.equal(useAuthStore.getState().user, null);
});

test("same-session token refresh does not invalidate a pending silent-login intent", async () => {
  setTrustedCredential("fcf3491caa40d1633ea20bad1d548f32");
  setStoredAuthTokens({
    accessToken: "access-before-refresh",
    refreshToken: "",
    sessionId: "same-session-during-recovery",
  });
  let resolveRecovery;
  const recoveryResponse = new Promise((resolve) => {
    resolveRecovery = resolve;
  });
  authApi.silentLogin = () => recoveryResponse;

  const pendingRecovery = useAuthStore.getState().silentLogin();
  await Promise.resolve();
  const oldBlob = localStorage.getItem("t2_auth_session_v2");
  setStoredAuthTokens({
    accessToken: "access-after-refresh",
    refreshToken: "",
    sessionId: "same-session-during-recovery",
  });
  const newBlob = localStorage.getItem("t2_auth_session_v2");
  await applyExternalAuthStorageChange(oldBlob, newBlob);
  resolveRecovery({
    access_token: "recovered-access",
    refresh_cookie: true,
    session_id: "recovered-session",
    trusted_session: "363291e349997da92b1e3d8ad78525ee",
    user: { user_id: "recovered-account", user_name: "恢复账号" },
  });

  assert.equal(await pendingRecovery, true);
  assert.equal(getStoredAuthTokens().sessionId, "recovered-session");
  assert.equal(getTrustedCredential(), "363291e349997da92b1e3d8ad78525ee");
  assert.equal(useAuthStore.getState().user?.user_id, "recovered-account");
});

test("same-session storage rotation preserves the authenticated app shell", async () => {
  const oldBlob = JSON.stringify({
    version: 2,
    tokenVersion: 1,
    accessToken: "old-access",
    refreshToken: "",
    sessionId: "same-session",
    backendScope: "https://packaged-api.game.example",
  });
  const newBlob = JSON.stringify({
    version: 2,
    tokenVersion: 2,
    accessToken: "new-access",
    refreshToken: "",
    sessionId: "same-session",
    backendScope: "https://packaged-api.game.example",
  });
  localStorage.setItem("t2_auth_session_v2", newBlob);
  useAuthStore.setState({
    user: { user_id: "same-account", user_name: "保留资料" },
    accessToken: "old-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
  });

  await applyExternalAuthStorageChange(oldBlob, newBlob);

  const state = useAuthStore.getState();
  assert.equal(state.accessToken, "new-access");
  assert.equal(state.refreshToken, "");
  assert.equal(state.user?.user_id, "same-account");
  assert.equal(state.isAuthenticated, true);
  assert.equal(state.hydrated, true);
  assert.equal(state.status, "authenticated");
});

test("explicit logout clears trusted credential", async () => {
  setTrustedCredential("f7797edd9e562ce183febd851b5121ee");

  await useAuthStore.getState().logout("current");

  assert.equal(getTrustedCredential(), "");
});

test("logout clears the original web session after its credentials rotate", async () => {
  setStoredAuthTokens({ accessToken: "old", refreshToken: "", sessionId: "same" });
  setTrustedCredential("a9a089195c68d2adeee23beaa2c3a93b");
  useAuthStore.setState({ user: { user_id: "same-account" }, isAuthenticated: true, status: "authenticated" });
  authApi.logout = async () => {
    setStoredAuthTokens({ accessToken: "rotated", refreshToken: "", sessionId: "same" });
  };

  await useAuthStore.getState().logout("current");

  assert.equal(getStoredAuthTokens().sessionId, "");
  assert.equal(getTrustedCredential(), "");
  assert.equal(useAuthStore.getState().status, "anonymous");
});

test("a delayed logout completion cannot clear a newer login session", async () => {
  setStoredAuthTokens({
    accessToken: "account-a-access",
    refreshToken: "",
    sessionId: "account-a-session",
  });
  setTrustedCredential("bbf5a89cd6bfb1f8b0a92ad00f532fe7");
  useAuthStore.setState({
    user: { user_id: "account-a", user_name: "账号 A" },
    accessToken: "account-a-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  authApi.logout = (...args) => {
    started.resolve(args);
    return response.promise;
  };

  const pendingLogout = useAuthStore.getState().logout("current");
  assert.deepEqual((await started.promise).slice(0, 2), ["current", "account-a-session"]);
  setTrustedCredential("f3deaa5c7b175a313f577ede9c8c36ab");
  setStoredAuthTokens({
    accessToken: "account-b-access",
    refreshToken: "",
    sessionId: "account-b-session",
  });
  useAuthStore.setState({
    user: { user_id: "account-b", user_name: "账号 B" },
    accessToken: "account-b-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  response.resolve({ ok: true });
  await assert.rejects(pendingLogout, /退出期间登录状态已变化/);

  assert.equal(getStoredAuthTokens().sessionId, "account-b-session");
  assert.equal(getTrustedCredential(), "f3deaa5c7b175a313f577ede9c8c36ab");
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.equal(useAuthStore.getState().status, "authenticated");
});

test("logout all rejection preserves the current tokens and trusted credential", async () => {
  setStoredAuthTokens({
    accessToken: "retryable-access",
    refreshToken: "",
    sessionId: "retryable-session",
  });
  setTrustedCredential("d2567ee1a31c6351c1a8337a40f9e7ec");
  useAuthStore.setState({
    user: { user_id: "logout-all-account" },
    accessToken: "retryable-access",
    refreshToken: "",
    isAuthenticated: true,
    status: "authenticated",
  });
  authApi.logout = async (scope) => {
    assert.equal(scope, "all");
    throw new Error("logout all unavailable");
  };

  await assert.rejects(
    () => useAuthStore.getState().logout("all"),
    /logout all unavailable/,
  );

  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "retryable-access",
    refreshToken: "",
    sessionId: "retryable-session",
    tokenVersion: 1,
  });
  assert.equal(getTrustedCredential(), "d2567ee1a31c6351c1a8337a40f9e7ec");
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(useAuthStore.getState().isAuthenticated, true);
});

test("successful logout all clears the current tokens and trusted credential", async () => {
  setStoredAuthTokens({
    accessToken: "logout-all-access",
    refreshToken: "",
    sessionId: "logout-all-session",
  });
  setTrustedCredential("4d0662eba2272f8b8fe6753181ee0980");
  useAuthStore.setState({
    user: { user_id: "logout-all-account" },
    accessToken: "logout-all-access",
    refreshToken: "",
    isAuthenticated: true,
    status: "authenticated",
  });
  authApi.logout = async (scope) => {
    assert.equal(scope, "all");
  };

  await useAuthStore.getState().logout("all");

  assert.equal(getStoredAuthTokens().accessToken, "");
  assert.equal(getStoredAuthTokens().refreshToken, "");
  assert.equal(getTrustedCredential(), "");
  assert.equal(useAuthStore.getState().status, "anonymous");
});
