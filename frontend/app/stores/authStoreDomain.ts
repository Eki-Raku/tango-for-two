/**
 * authStoreDomain —— 认证 Store 的可测纯逻辑层
 *
 * 职责：承载 authStore 中各个 action 内部的可验证业务逻辑（发码、注册、登录、登出、
 *       静默登录单飞协调状态、会话意图比对、token/受信凭证落地等），使 store 主文件
 *       只保留 zustand 的 setState 编排与公开 API。
 * 边界：本模块不依赖 React、不引入 zustand；通过参数接收 set/get，并通过访问器读写
 *       authStore 主文件保留的模块级静默登录单飞状态。所有行为均自 authStore.ts 顺序
 *       保真迁出（命名、逻辑逐字一致）。
 */

import type { StoreApi } from "zustand";

import {
  authApi,
  type AuthUserProfile,
  type SendCodeResponse,
} from "~/lib/api/auth";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { refreshAccessTokenSingleFlight } from "~/lib/auth-session";
import { AuthSessionMutationLockUnavailableError, withAuthSessionMutationLock } from "~/lib/auth-session-mutation";
import {
  clearStoredAuthTokens,
  getStoredAuthTokenSnapshot,
  getStoredAuthTokens,
  hasSessionRefresh,
  setStoredAuthTokens,
} from "~/lib/auth-tokens";
import {
  clearTrustedCredential,
  getStoredDeviceId,
  getTrustedCredential,
  setTrustedCredential,
} from "~/lib/device-identity";
import { getRuntimeConfig, loadRuntimeConfig } from "~/lib/runtime-config";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { clearCachedStaticResourceMetadata } from "~/lib/static-resource-cache";
import { AndroidSessionUnavailableError, invalidateAndroidSession } from "~/lib/android-native-session";
import { fenceNativeGameSession, invalidateNativeGameSession, isNativeGameSessionFenced, rememberNativeGameProfile } from "~/lib/native-game-auth";
import { httpTransport } from "~/lib/api/transport";
import { isNativeGame } from "~/lib/native-game-runtime";
import type { AuthState, RegistrationOutcome } from "./authStore";

/** zustand setState 的类型别名，供 domain 函数接收。 */
export type StoreSet = StoreApi<AuthState>["setState"];
/** zustand getState 的类型别名，供 domain 函数接收。 */
export type StoreGet = StoreApi<AuthState>["getState"];

/** register / login 调用 applyExternalAuthStorageChange 时所需的依赖。 */
export const anonymousAuthState = {
  user: null,
  accessToken: "",
  refreshToken: "",
  isAuthenticated: false,
  hydrated: true,
  status: "anonymous",
  error: null,
} as const;

/** 设备切换到另一会话时，需要重新读取身份后才能使用已有凭据。 */
export function unverifiedAuthSession(tokens: { accessToken: string; refreshToken: string }) {
  return {
    ...anonymousAuthState,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    hydrated: false,
    status: "idle" as const,
  };
}

export type AuthStoreDomainDeps = {
  applyExternalAuthStorageChange: (oldValue: string | null, newValue: string | null) => Promise<void>;
};

/** 统一构造可被 UI 消费的 StoreError。 */
export function storeError(error: unknown, fallback: string) {
  return {
    message: errorUserMessage(error, fallback),
    timestamp: Date.now(),
  };
}

/** 仅开发环境打印认证探针日志。 */
export function authProbe(event: string, details: Record<string, unknown> = {}) {
  if (!import.meta.env?.DEV) return;
  console.debug(`[t2-auth] ${event} ${JSON.stringify(details)}`);
}

/** 判定错误是否属于可重试的瞬时错误（限流/5xx/特定错误码/锁不可用）。 */
export function isTransientAuthError(error: unknown): boolean {
  return error instanceof AndroidSessionUnavailableError || error instanceof AuthSessionMutationLockUnavailableError || (
    isApiError(error) && (
      error.httpStatus === 429
      || error.httpStatus >= 500
      || error.errorCode === "COMMON-9004" && error.httpStatus === 503
      || error.errorCode === "COMMON-9008"
    )
  );
}

/** 原生游戏端离线或云端暂不可达时（网络异常或 503 退避），允许降级使用本机已验证会话。 */
export function isNativeOfflineAuthError(error: unknown): boolean {
  return isNativeGame() && isApiError(error) && (
    error.errorCode === "NETWORK_ERROR"
    || (error.errorCode === "COMMON-9004" && error.httpStatus === 503)
  );
}

// 静默登录是单飞协调的：模块级状态保留在 authStore 主文件之外，这里通过访问器读写，
// 以免与其他 action 的提取产生循环依赖。
export type SilentLoginIntent = {
  generation: number;
  backendScope: string;
  tokenBackendScope: string;
  trustedCredential: string;
  sessionId: string;
  tokenVersion: number;
  hasTokenPair: boolean;
};

let silentLoginInFlight: Promise<boolean> | null = null;
let silentLoginGeneration = 0;
let activeSilentLoginIntent: SilentLoginIntent | null = null;

/** 读取当前进行中的静默登录单飞 Promise。 */
export const getSilentLoginInFlight = () => silentLoginInFlight;
/** 写入当前进行中的静默登录单飞 Promise。 */
export const setSilentLoginInFlight = (value: Promise<boolean> | null) => {
  silentLoginInFlight = value;
};
/** 递增静默登录代际并回传新值，使旧的进行中请求作废。 */
export const bumpSilentLoginGeneration = () => ++silentLoginGeneration;
/** 读取当前静默登录代际，用于丢弃过期的恢复尝试。 */
export const getSilentLoginGeneration = () => silentLoginGeneration;
/** 读取当前被激活的静默登录意图。 */
export const getActiveSilentLoginIntent = () => activeSilentLoginIntent;
/** 写入当前被激活的静默登录意图。 */
export const setActiveSilentLoginIntent = (value: SilentLoginIntent | null) => {
  activeSilentLoginIntent = value;
};
/** 读取当前静默登录意图对应的 backendScope（供事件层判断跨域失效）。 */
export const getActiveSilentLoginScope = () => activeSilentLoginIntent?.backendScope || "";

/** 取消任何进行中的受信设备恢复，使旧的单飞静默登录作废。 */
export function cancelPendingTrustedDeviceRecovery(): void {
  silentLoginGeneration += 1;
  silentLoginInFlight = null;
  activeSilentLoginIntent = null;
}

/** 判定给定静默登录意图是否仍是当前有效的（未被并发变更作废）。 */
export function silentLoginIntentIsCurrent(intent: SilentLoginIntent): boolean {
  if (
    intent.generation !== silentLoginGeneration
    || activeSilentLoginIntent?.generation !== intent.generation
    || normalizeBackendScope(getRuntimeConfig().backendPath) !== intent.backendScope
    || getTrustedCredential(intent.backendScope) !== intent.trustedCredential
    || getStoredAuthTokenSnapshot().backendScope !== intent.tokenBackendScope
  ) {
    return false;
  }
  const latestTokens = getStoredAuthTokens(intent.backendScope);
  return (
    latestTokens.sessionId === intent.sessionId
    && Boolean(latestTokens.accessToken && hasSessionRefresh(latestTokens)) === intent.hasTokenPair
  );
}

type AuthStorageIntent = {
  backendScope: string;
  tokenBackendScope: string;
  sessionId: string;
  tokenVersion: number;
  hasTokenPair: boolean;
  trustedCredential: string;
};

/** 在请求发起前捕获会话落地意图快照，用于提交时比对是否被并发变更覆盖。 */
export function captureAuthStorageIntent(backendPath: string): AuthStorageIntent {
  const snapshot = getStoredAuthTokenSnapshot();
  return {
    backendScope: normalizeBackendScope(backendPath),
    tokenBackendScope: snapshot.backendScope,
    sessionId: snapshot.sessionId,
    tokenVersion: snapshot.tokenVersion,
    hasTokenPair: Boolean(snapshot.accessToken && hasSessionRefresh(snapshot)),
    trustedCredential: getTrustedCredential(backendPath),
  };
}

/** 比对当前存储状态与捕获的意图是否一致（未被外部并发写覆盖）。 */
export function authStorageIntentIsCurrent(intent: AuthStorageIntent): boolean {
  const snapshot = getStoredAuthTokenSnapshot();
  return (
    normalizeBackendScope(getRuntimeConfig().backendPath) === intent.backendScope
    && snapshot.backendScope === intent.tokenBackendScope
    && snapshot.sessionId === intent.sessionId
    && snapshot.tokenVersion === intent.tokenVersion
    && Boolean(snapshot.accessToken && hasSessionRefresh(snapshot)) === intent.hasTokenPair
    && getTrustedCredential(intent.backendScope) === intent.trustedCredential
  );
}

/** 发送验证码并透传结果；等待与错误由表单管理，不占用或覆盖全局认证状态。 */
export const runSendCode = async (
  _set: StoreSet,
  _get: StoreGet,
  target: Parameters<AuthState["sendCode"]>[0],
  channel: Parameters<AuthState["sendCode"]>[1],
  purpose: Parameters<AuthState["sendCode"]>[2],
): Promise<SendCodeResponse> => {
  await loadRuntimeConfig();
  const backendPath = getRuntimeConfig().backendPath;
  return authApi.sendCode(target, channel, purpose, backendPath);
};

/** 注册账号并落地 token/受信凭证。 */
export const runRegister = async (
  set: StoreSet,
  get: StoreGet,
  payload: Parameters<AuthState["register"]>[0],
  deps: AuthStoreDomainDeps,
): Promise<RegistrationOutcome> => {
  cancelPendingTrustedDeviceRecovery();
  set({ status: "loading", error: null });
  let intent: AuthStorageIntent | undefined;
  try {
    await loadRuntimeConfig();
    const backendPath = getRuntimeConfig().backendPath;
    intent = captureAuthStorageIntent(backendPath);
    const result = await authApi.register(payload, backendPath);

    const committed = await withAuthSessionMutationLock(backendPath, () => {
      if (!intent || !authStorageIntentIsCurrent(intent)) return false;
      setTrustedCredential(result.trusted_session, backendPath);
      const tokens = setStoredAuthTokens({
        accessToken: result.access_token,
        refreshToken: result.refresh_token,
        sessionId: result.session_id,
      }, backendPath);
      set({
        user: result.user,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        isAuthenticated: true,
        hydrated: true,
        status: "authenticated",
        error: null,
      });
      return true;
    });
    if (committed) await rememberNativeGameProfile(backendPath, result.user).catch(() => {});
    else {
      await invalidateNativeGameSession({ backendScope: normalizeBackendScope(backendPath), sessionId: result.session_id }).catch(() => {});
      await deps.applyExternalAuthStorageChange(null, null);
    }
    return { registration_status: "registered" };
  } catch (error) {
    if (intent && !authStorageIntentIsCurrent(intent)) throw error;
    set({
      status: error instanceof AuthSessionMutationLockUnavailableError
        ? (get().isAuthenticated ? "authenticated" : "unavailable")
        : "anonymous",
      error: storeError(error, "注册失败"),
    });
    throw error;
  }
};

/** 使用验证码登录并落地 token/受信凭证。 */
export const runLogin = async (
  set: StoreSet,
  get: StoreGet,
  payload: Parameters<AuthState["login"]>[0],
  deps: AuthStoreDomainDeps,
): Promise<void> => {
  cancelPendingTrustedDeviceRecovery();
  set({ status: "loading", error: null });
  let intent: AuthStorageIntent | undefined;
  try {
    await loadRuntimeConfig();
    const backendPath = getRuntimeConfig().backendPath;
    intent = captureAuthStorageIntent(backendPath);
    const result = await authApi.login(payload, backendPath);
    if (authStorageIntentIsCurrent(intent)) {
      await import("~/lib/webPush").then(({ disconnectWebPush }) =>
        disconnectWebPush(backendPath)).catch(() => {});
    }
    let persistedTokens = getStoredAuthTokens(backendPath);
    const committed = await withAuthSessionMutationLock(backendPath, () => {
      if (!intent || !authStorageIntentIsCurrent(intent)) return false;
      setTrustedCredential(result.trusted_session, backendPath);
      persistedTokens = setStoredAuthTokens({
        accessToken: result.access_token,
        refreshToken: result.refresh_token,
        sessionId: result.session_id,
      }, backendPath);
      set({
        user: result.user,
        accessToken: persistedTokens.accessToken,
        refreshToken: persistedTokens.refreshToken,
        isAuthenticated: true,
        hydrated: true,
        status: "authenticated",
        error: null,
      });
      return true;
    });
    if (!committed) {
      await invalidateNativeGameSession({ backendScope: normalizeBackendScope(backendPath), sessionId: result.session_id }).catch(() => {});
      await deps.applyExternalAuthStorageChange(null, null);
      return;
    }
    await rememberNativeGameProfile(backendPath, result.user).catch(() => {});
    authProbe("login.persisted", {
      hasAccessToken: Boolean(persistedTokens.accessToken),
      hasRefreshToken: hasSessionRefresh(persistedTokens),
      hasTrustedCredential: Boolean(getTrustedCredential(backendPath)),
      accessTokenLength: persistedTokens.accessToken.length,
      refreshTokenLength: persistedTokens.refreshToken.length,
      accessTokenSegments: persistedTokens.accessToken.split(".").length,
    });
  } catch (error) {
    if (intent && !authStorageIntentIsCurrent(intent)) throw error;
    set({
      status: error instanceof AuthSessionMutationLockUnavailableError
        ? (get().isAuthenticated ? "authenticated" : "unavailable")
        : "anonymous",
      error: storeError(error, "登录失败"),
    });
    throw error;
  }
};

/** 本机退出立即屏蔽端内数据；退出全部设备仍须由服务端先确认。 */
export const runLogout = async (
  set: StoreSet,
  get: StoreGet,
  scope: Parameters<AuthState["logout"]>[0],
  deps: AuthStoreDomainDeps,
): Promise<void> => {
  cancelPendingTrustedDeviceRecovery();
  const accountId = get().user?.user_id || "";
  const backendPath = getRuntimeConfig().backendPath;
  const backendScope = normalizeBackendScope(backendPath);
  const logoutTokens = getStoredAuthTokenSnapshot();
  const nativeCurrentLogout = isNativeGame() && scope === "current";
  const clearLocalSession = async () => {
    const cleared = await withAuthSessionMutationLock(backendPath, () => {
      const current = getStoredAuthTokenSnapshot();
      if (normalizeBackendScope(getRuntimeConfig().backendPath) !== backendScope
        || current.backendScope !== logoutTokens.backendScope || current.sessionId !== logoutTokens.sessionId) return false;
      clearCachedStaticResourceMetadata({ backendPath, accountId });
      clearTrustedCredential();
      clearStoredAuthTokens();
      set(anonymousAuthState);
      return true;
    });
    if (!cleared) throw new Error("退出期间登录状态已变化，请确认当前账号。");
  };
  const invalidateLocalSession = () => isNativeGame()
    ? invalidateNativeGameSession(logoutTokens)
    : invalidateAndroidSession(logoutTokens);
  if (nativeCurrentLogout) {
    // This flight is bound to the captured credential even after local logout or replacement.
    // Do not replay it through the generic auth retry, which can establish a new login.
    fenceNativeGameSession(logoutTokens);
    set({ user: null, isAuthenticated: false, status: "loading", error: null });
    if (logoutTokens.accessToken && logoutTokens.backendScope === normalizeBackendScope(backendPath)) {
      void httpTransport.request(`${logoutTokens.backendScope}/api/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${logoutTokens.accessToken}`,
          "X-T2-Device-Id": getStoredDeviceId() || "" },
        body: JSON.stringify({ scope }),
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      }).catch(() => {});
    }
    try { await invalidateLocalSession(); }
    catch {
      if (getStoredAuthTokenSnapshot().sessionId === logoutTokens.sessionId) {
        set({ error: storeError(null, "暂时无法清除本机登录，请重试退出。") });
      }
      throw new Error("暂时无法清除本机登录，请重试退出。");
    }
    await clearLocalSession();
    return;
  }
  await import("~/lib/webPush").then(({ disconnectWebPush }) =>
    disconnectWebPush(backendPath)).catch(() => {});
  if (scope === "all") {
    if (logoutTokens.accessToken && logoutTokens.sessionId) {
      await authApi.logout(scope, logoutTokens.sessionId, backendPath);
    }
    await invalidateLocalSession();
    await clearLocalSession();
    return;
  }
  try {
    if (logoutTokens.accessToken && logoutTokens.sessionId) {
      await authApi.logout(scope, logoutTokens.sessionId, backendPath);
    }
  } catch {
    // Token clearing is the authoritative client-side logout action.
  } finally {
    await invalidateLocalSession();
    await clearLocalSession();
  }
};

/** 用 refreshToken 单飞刷新访问令牌。 */
export const runRefresh = async (
  set: StoreSet,
  get: StoreGet,
): Promise<boolean> => {
  const backendPath = getRuntimeConfig().backendPath;
  const tokens = getStoredAuthTokens(backendPath);
  if (!hasSessionRefresh(tokens)) return false;
  const result = await refreshAccessTokenSingleFlight(backendPath);
  if (result === "refreshed") {
    const nextTokens = getStoredAuthTokens(backendPath);
    set({
      accessToken: nextTokens.accessToken,
      refreshToken: nextTokens.refreshToken,
      error: null,
    });
    return true;
  }
  if (result === "transient-failure") {
    set({
      error: storeError(new Error("暂时无法连接服务"), "暂时无法连接服务"),
    });
  }
  return false;
};

/** 拉取并更新当前用户资料。 */
export const runLoadProfile = async (
  set: StoreSet,
  get: StoreGet,
): Promise<AuthUserProfile | null> => {
  await loadRuntimeConfig();
  const backendPath = getRuntimeConfig().backendPath;
  const initial = getStoredAuthTokenSnapshot();
  const current = () => {
    const credentials = getStoredAuthTokenSnapshot();
    return normalizeBackendScope(getRuntimeConfig().backendPath) === normalizeBackendScope(backendPath)
      && credentials.backendScope === initial.backendScope && credentials.sessionId === initial.sessionId
      && !isNativeGameSessionFenced(initial);
  };
  if (isNativeGameSessionFenced(initial)) return null;
  try {
    const user = await authApi.profile(backendPath);
    if (!current()) return null;
    set({
      user,
      isAuthenticated: true,
      hydrated: true,
      status: "authenticated",
      error: null,
    });
    void rememberNativeGameProfile(backendPath, user).catch(() => {});
    return user;
  } catch (error) {
    if (!current()) return null;
    if (isTransientAuthError(error) || isNativeOfflineAuthError(error)) {
      if (get().isAuthenticated && isNativeOfflineAuthError(error)) return null;
      set({
        hydrated: true,
        status: "unavailable",
        error: storeError(error, "暂时无法连接服务"),
      });
      return null;
    }
    void invalidateNativeGameSession(initial).catch(() => {});
    set({
      user: null,
      accessToken: "",
      refreshToken: "",
      isAuthenticated: false,
      hydrated: true,
      status: "anonymous",
      error: storeError(error, "登录已过期"),
    });
    return null;
  }
};

/** 合并更新当前用户资料的部分字段。 */
export const runUpdateUser = (
  set: StoreSet,
  get: StoreGet,
  patch: Parameters<AuthState["updateUser"]>[0],
): void => {
  const current = get().user;
  if (!current) return;
  set({ user: { ...current, ...patch } });
};
