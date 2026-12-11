import { assert, test, MemoryStorage, nativeFetch, bootstrapFetch, clearAuthSession, refreshAccessTokenSingleFlight, authApi, roleApi, ApiError, getTrustedCredential, setTrustedCredential, getStoredAuthTokens, setStoredAuthTokens, applyExternalAuthStorageChange, useAuthStore, originalLogout, originalLogin, originalSilentLogin, originalProfile, originalFetch } from "../authStoreTrustedCredential.support.mjs";

test.beforeEach(() => {
  authApi.logout = originalLogout;
  authApi.login = originalLogin;
  authApi.silentLogin = originalSilentLogin;
  authApi.profile = originalProfile;
  globalThis.fetch = originalFetch;
  navigator.locks = undefined;
  localStorage.clear();
  localStorage.onGet = null;
  useAuthStore.setState({
    user: null,
    accessToken: "",
    refreshToken: "",
    isAuthenticated: false,
    hydrated: true,
    status: "anonymous",
    error: null,
  });
});

test.after(() => {
  authApi.logout = originalLogout;
  authApi.login = originalLogin;
  authApi.silentLogin = originalSilentLogin;
  authApi.profile = originalProfile;
  globalThis.fetch = nativeFetch;
});

test("login uses one captured backend for the request and persisted token result", async () => {
  let requestBackend = "";
  authApi.login = async (_payload, backendPath) => {
    requestBackend = backendPath;
    return {
      access_token: "stable-login-access",
      refresh_cookie: true,
      session_id: "stable-login-session",
      user: { user_id: "stable-account", user_name: "稳定账号" },
    };
  };

  await useAuthStore.getState().login({
    target: "stable@example.test",
    channel: "email",
    code: "123456",
  });

  assert.equal(requestBackend, "https://packaged-api.game.example");
  const stored = JSON.parse(localStorage.getItem("t2_auth_session_v2"));
  assert.equal(stored.backendScope, requestBackend);
  assert.equal(stored.sessionId, "stable-login-session");
});

test("login fails closed without browser coordination and preserves the newer hydrated session", async () => {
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
  authApi.login = async () => ({
    access_token: "account-a-access",
    refresh_cookie: true,
    session_id: "account-a-session",
    user: { user_id: "account-a", user_name: "账号 A" },
  });
  navigator.locks = undefined;
  const nodeProcess = globalThis.process;
  globalThis.process = undefined;
  try {
    await assert.rejects(
      useAuthStore.getState().login({
        target: "account-a@example.test",
        channel: "email",
        code: "123456",
      }),
      /session storage is temporarily unavailable/,
    );
  } finally {
    globalThis.process = nodeProcess;
  }

  assert.equal(getStoredAuthTokens().sessionId, "account-b-session");
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.equal(useAuthStore.getState().isAuthenticated, true);
  assert.equal(useAuthStore.getState().status, "authenticated");
});

test("hydrate coordination failure preserves an already-known newer session in Zustand", async () => {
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
    hydrated: false,
    status: "idle",
    error: null,
  });
  navigator.locks = undefined;
  const nodeProcess = globalThis.process;
  globalThis.process = undefined;
  try {
    await useAuthStore.getState().hydrate();
  } finally {
    globalThis.process = nodeProcess;
  }

  assert.equal(getStoredAuthTokens().sessionId, "account-b-session");
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.equal(useAuthStore.getState().isAuthenticated, true);
  assert.equal(useAuthStore.getState().status, "authenticated");
});

test("a completed login wins against an older in-flight refresh through the shared mutation lock", async () => {
  setStoredAuthTokens({
    accessToken: "account-a-access",
    refreshToken: "",
    sessionId: "account-a-session",
  });
  useAuthStore.setState({
    user: { user_id: "account-a", user_name: "账号 A" },
    accessToken: "account-a-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  let markRefreshStarted;
  const refreshStarted = new Promise((resolve) => {
    markRefreshStarted = resolve;
  });
  let resolveRefresh;
  const pendingRefresh = refreshAccessTokenSingleFlight(
    "https://packaged-api.game.example",
    async () => new Promise((resolve) => {
      resolveRefresh = resolve;
      markRefreshStarted();
    }),
  );
  authApi.login = async () => ({
    access_token: "account-b-access",
    refresh_cookie: true,
    session_id: "account-b-session",
    user: { user_id: "account-b", user_name: "账号 B" },
  });

  await refreshStarted;
  await useAuthStore.getState().login({
    target: "account-b@example.test",
    channel: "email",
    code: "123456",
  });
  resolveRefresh({
    accessToken: "stale-account-a-access",
    refreshToken: "",
    sessionId: "account-a-session",
  });

  assert.equal(await pendingRefresh, "session-replaced");
  assert.equal(getStoredAuthTokens().sessionId, "account-b-session");
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.equal(useAuthStore.getState().status, "authenticated");
});

test("an older login response cannot replace a newer externally committed session", async () => {
  let markLoginStarted;
  const loginStarted = new Promise((resolve) => {
    markLoginStarted = resolve;
  });
  let resolveAccountALogin;
  authApi.login = async () => {
    markLoginStarted();
    return new Promise((resolve) => {
      resolveAccountALogin = resolve;
    });
  };
  authApi.profile = async () => ({ user_id: "account-b", user_name: "账号 B" });

  const pendingAccountALogin = useAuthStore.getState().login({
    target: "account-a@example.test",
    channel: "email",
    code: "123456",
  });
  await loginStarted;
  const previousBlob = localStorage.getItem("t2_auth_session_v2");
  setTrustedCredential("f3deaa5c7b175a313f577ede9c8c36ab");
  setStoredAuthTokens({
    accessToken: "account-b-access",
    refreshToken: "",
    sessionId: "account-b-session",
  });
  await applyExternalAuthStorageChange(
    previousBlob,
    localStorage.getItem("t2_auth_session_v2"),
  );
  resolveAccountALogin({
    access_token: "stale-account-a-access",
    refresh_cookie: true,
    session_id: "stale-account-a-session",
    user: { user_id: "account-a", user_name: "账号 A" },
  });

  await pendingAccountALogin;

  assert.equal(getStoredAuthTokens().sessionId, "account-b-session");
  assert.equal(getTrustedCredential(), "f3deaa5c7b175a313f577ede9c8c36ab");
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
});

test("hydrate clears backend-bound sid-less tokens without calling refresh", async () => {
  setStoredAuthTokens({
    accessToken: "sidless-access",
    refreshToken: "",
    sessionId: "",
  });
  useAuthStore.setState({ hydrated: false, status: "idle" });
  let profileCalls = 0;
  globalThis.fetch = async (url) => {
    throw new Error(`sid-less credentials must not be refreshed: ${String(url)}`);
  };
  authApi.profile = async () => {
    profileCalls += 1;
    return { user_id: "legacy-account", user_name: "不得放行" };
  };

  await useAuthStore.getState().hydrate();

  assert.equal(profileCalls, 0);
  assert.equal(useAuthStore.getState().status, "anonymous");
  assert.equal(useAuthStore.getState().isAuthenticated, false);
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(getStoredAuthTokens().sessionId, "");
  assert.equal(getStoredAuthTokens().accessToken, "");
  assert.equal(getStoredAuthTokens().refreshToken, "");
});

test("a fresh session uses a backend-bound trusted credential exactly once without refresh", async () => {
  setTrustedCredential("ebbc96deb292380701085742eafa582f");
  useAuthStore.setState({ hydrated: false, status: "idle" });
  let profileCalls = 0;
  let silentLoginCalls = 0;
  let refreshCalls = 0;
  let resolveTrustedLogin;
  let notifyTrustedStarted;
  const trustedLoginStarted = new Promise(resolve => { notifyTrustedStarted = resolve; });
  const trustedLoginReply = new Promise(resolve => { resolveTrustedLogin = resolve; });
  globalThis.fetch = async (url) => {
    refreshCalls += 1;
    throw new Error(`an anonymous session must not attempt refresh: ${String(url)}`);
  };
  authApi.profile = async () => {
    profileCalls += 1;
    return { user_id: "legacy-account", user_name: "不得读取旧 token" };
  };
  authApi.silentLogin = async () => {
    silentLoginCalls += 1;
    notifyTrustedStarted();
    return trustedLoginReply;
  };

  const hydration = useAuthStore.getState().hydrate();
  await Promise.race([trustedLoginStarted, hydration]);
  assert.equal(silentLoginCalls, 1);
  assert.equal(useAuthStore.getState().hydrated, false);
  assert.equal(useAuthStore.getState().status, "hydrating");
  assert.equal(useAuthStore.getState().isAuthenticated, false);
  resolveTrustedLogin({
    access_token: "trusted-access",
    refresh_cookie: true,
    session_id: "trusted-session",
    trusted_session: "ebbc96deb292380701085742eafa582f",
    user: { user_id: "trusted-account", user_name: "受信设备账号" },
  });
  await hydration;

  assert.equal(profileCalls, 0, "the sid-less legacy access token must never reach profile");
  assert.equal(refreshCalls, 0, "origin-less tokens never reach the refresh endpoint");
  assert.equal(silentLoginCalls, 1, "trusted recovery remains single-flight");
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "trusted-access",
    refreshToken: "",
    sessionId: "trusted-session",
    tokenVersion: 1,
  });
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(useAuthStore.getState().hydrated, true);
  assert.equal(useAuthStore.getState().user?.user_id, "trusted-account");
});

