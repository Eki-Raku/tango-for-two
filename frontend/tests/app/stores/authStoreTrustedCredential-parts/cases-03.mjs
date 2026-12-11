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

test("a stale profile response cannot authenticate the session that was replaced during hydrate", async () => {
  setStoredAuthTokens({ accessToken: "access-a", refreshToken: "", sessionId: "session-a" });
  useAuthStore.setState({ hydrated: false, status: "idle" });
  let resolveAccountAProfile;
  const accountAProfile = new Promise((resolve) => {
    resolveAccountAProfile = resolve;
  });
  let profileCalls = 0;
  authApi.profile = async () => {
    profileCalls += 1;
    if (profileCalls === 1) return accountAProfile;
    return { user_id: "account-b", user_name: "账号 B" };
  };

  const hydration = useAuthStore.getState().hydrate();
  await new Promise((resolve) => setTimeout(resolve, 0));
  setStoredAuthTokens({ accessToken: "access-b", refreshToken: "", sessionId: "session-b" });
  resolveAccountAProfile({ user_id: "account-a", user_name: "账号 A" });
  await hydration;

  assert.equal(profileCalls, 2);
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(getStoredAuthTokens().sessionId, "session-b");
});

test("a stale profile failure cannot log out the replacement session during hydrate", async () => {
  setStoredAuthTokens({ accessToken: "access-a", refreshToken: "", sessionId: "session-a" });
  useAuthStore.setState({ hydrated: false, status: "idle" });
  let rejectAccountAProfile;
  const accountAProfile = new Promise((_, reject) => {
    rejectAccountAProfile = reject;
  });
  let profileCalls = 0;
  authApi.profile = async () => {
    profileCalls += 1;
    if (profileCalls === 1) return accountAProfile;
    return { user_id: "account-b", user_name: "账号 B" };
  };

  const hydration = useAuthStore.getState().hydrate();
  await new Promise((resolve) => setTimeout(resolve, 0));
  setStoredAuthTokens({ accessToken: "access-b", refreshToken: "", sessionId: "session-b" });
  rejectAccountAProfile(new Error("账号 A 的旧 profile 失败"));
  await hydration;

  assert.equal(profileCalls, 2);
  assert.equal(useAuthStore.getState().user?.user_id, "account-b");
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(getStoredAuthTokens().sessionId, "session-b");
});

test("terminal expiry silently restores a valid trusted device instead of routing to login", async () => {
  setStoredAuthTokens({
    accessToken: "expired-access",
    refreshToken: "",
    sessionId: "expired-session",
  });
  setTrustedCredential("49e4c6c6e43b2208d92ec71476c51dd0");
  assert.equal(getTrustedCredential(), "49e4c6c6e43b2208d92ec71476c51dd0");
  useAuthStore.setState({
    user: { user_id: "trusted-account", user_name: "恢复前" },
    accessToken: "expired-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
  });
  let calls = 0;
  authApi.silentLogin = async () => {
    calls += 1;
    return {
      access_token: "recovered-access",
      refresh_cookie: true,
      session_id: "recovered-session",
      trusted_session: "49e4c6c6e43b2208d92ec71476c51dd0",
      user: { user_id: "trusted-account", user_name: "恢复后" },
    };
  };

  await clearAuthSession("refresh-rejected");
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls, 1);
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "recovered-access",
    refreshToken: "",
    sessionId: "recovered-session",
    tokenVersion: 1,
  });
  const state = useAuthStore.getState();
  assert.equal(state.status, "authenticated");
  assert.equal(state.isAuthenticated, true);
  assert.equal(state.user?.user_name, "恢复后");
  assert.equal(getTrustedCredential(), "49e4c6c6e43b2208d92ec71476c51dd0");
});

test("a protected request replays after the real auth store commits trusted silent login", async () => {
  const backendPath = "https://packaged-api.game.example";
  setStoredAuthTokens({
    accessToken: "expired-access",
    refreshToken: "",
    sessionId: "expired-session",
  }, backendPath);
  setTrustedCredential("f0a02a76ad19f94f846cacfaae784ece", backendPath);
  useAuthStore.setState({
    user: { user_id: "trusted-account", user_name: "恢复前" },
    accessToken: "expired-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });

  let resolveSilentLogin;
  let markSilentLoginStarted;
  const silentLoginStarted = new Promise((resolve) => {
    markSilentLoginStarted = resolve;
  });
  authApi.silentLogin = () => {
    markSilentLoginStarted();
    return new Promise((resolve) => {
      resolveSilentLogin = resolve;
    });
  };

  const authHeaders = [];
  let protectedCalls = 0;
  globalThis.fetch = async (url, init = {}) => {
    const requestUrl = String(url);
    if (requestUrl.endsWith("/api/auth/refresh")) {
      return new Response(JSON.stringify({
        code: 401,
        msg: "登录状态无效，请重新登录",
        data: { error_code: "AUTH-1003" },
      }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (requestUrl.endsWith("/api/role/avatar/generate/start")) {
      protectedCalls += 1;
      authHeaders.push(new Headers(init.headers).get("Authorization"));
      if (protectedCalls === 1) {
        return new Response(JSON.stringify({
          code: 401,
          msg: "登录状态无效，请重新登录",
          data: { error_code: "AUTH-1003" },
        }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({
        code: 200,
        msg: "ok",
        data: { task_id: "replayed-task", role_id: 42, status: "pending" },
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected request: ${requestUrl}`);
  };

  const pendingRequest = roleApi.startAvatarGeneration(42, backendPath);
  await silentLoginStarted;
  // Let api/core install waitForTrustedSessionReplacement after the terminal
  // refresh before releasing the real store's silent-login response.
  await new Promise((resolve) => setTimeout(resolve, 0));
  resolveSilentLogin({
    access_token: "recovered-access",
    refresh_cookie: true,
    session_id: "recovered-session",
    trusted_session: "e0395a1f513c7fd343fd77c0fb0d4cac",
    user: { user_id: "trusted-account", user_name: "恢复后" },
  });

  const task = await pendingRequest;
  assert.equal(task.task_id, "replayed-task");
  assert.deepEqual(authHeaders, ["Bearer expired-access", "Bearer recovered-access"]);
  assert.equal(protectedCalls, 2);
});

test("rate-limited trusted-device recovery preserves the credential for a later retry", async () => {
  setStoredAuthTokens({
    accessToken: "expired-access",
    refreshToken: "",
    sessionId: "expired-session",
  });
  setTrustedCredential("e3c0df865f4bd13ca1475d8795e8504c");
  useAuthStore.setState({
    user: { user_id: "trusted-account", user_name: "恢复中" },
    accessToken: "expired-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  let calls = 0;
  authApi.silentLogin = async () => {
    calls += 1;
    throw new ApiError({
      errorCode: "COMMON-9008",
      httpStatus: 429,
      userMessage: "请求过于频繁，请稍后再试",
    });
  };

  await clearAuthSession("access-token-rejected-after-refresh");
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls, 1);
  assert.equal(getTrustedCredential(), "e3c0df865f4bd13ca1475d8795e8504c");
  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "",
    refreshToken: "",
    sessionId: "",
    tokenVersion: 0,
  });
  const state = useAuthStore.getState();
  assert.equal(state.status, "unavailable");
  assert.equal(state.isAuthenticated, false);
  assert.equal(state.error?.message, "请求过于频繁，请稍后再试");
});

test("rate-limited trusted-device recovery waits for an explicit retry instead of hammering the device limit", async () => {
  setStoredAuthTokens({
    accessToken: "expired-access",
    refreshToken: "",
    sessionId: "expired-session",
  });
  setTrustedCredential("e3c0df865f4bd13ca1475d8795e8504c");
  useAuthStore.setState({
    user: { user_id: "trusted-account", user_name: "恢复中" },
    accessToken: "expired-access",
    refreshToken: "",
    isAuthenticated: true,
    hydrated: true,
    status: "authenticated",
    error: null,
  });
  let calls = 0;
  authApi.silentLogin = async () => {
    calls += 1;
    throw new ApiError({
      errorCode: "COMMON-9008",
      httpStatus: 429,
      userMessage: "请求过于频繁，请稍后再试",
    });
  };

  await clearAuthSession("access-token-rejected-after-refresh");
  await new Promise((resolve) => setTimeout(resolve, 0));
  await clearAuthSession("duplicate-auth-expiry");
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls, 1);
  assert.equal(getTrustedCredential(), "e3c0df865f4bd13ca1475d8795e8504c");
  assert.equal(useAuthStore.getState().status, "unavailable");
});

test("concurrent trusted-device recoveries share one rotating request", async () => {
  setTrustedCredential("c73708dab9d4da1fa3929eb16036c9d0");
  let resolveRecovery;
  const recoveryResponse = new Promise((resolve) => {
    resolveRecovery = resolve;
  });
  let calls = 0;
  authApi.silentLogin = () => {
    calls += 1;
    return recoveryResponse;
  };

  const firstRecovery = useAuthStore.getState().silentLogin();
  const duplicateRecovery = useAuthStore.getState().silentLogin();
  await Promise.resolve();
  assert.equal(calls, 1);
  resolveRecovery({
    access_token: "rotated-access",
    refresh_cookie: true,
    session_id: "rotated-session",
    trusted_session: "d67f19f7cfc29c4c74cd26938801f89d",
    user: { user_id: "trusted-account", user_name: "恢复完成" },
  });
  assert.equal(await firstRecovery, true);
  assert.equal(await duplicateRecovery, true);

  assert.deepEqual(getStoredAuthTokens(), {
    accessToken: "rotated-access",
    refreshToken: "",
    sessionId: "rotated-session",
    tokenVersion: 1,
  });
  assert.equal(getTrustedCredential(), "d67f19f7cfc29c4c74cd26938801f89d");
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(useAuthStore.getState().isAuthenticated, true);
});
