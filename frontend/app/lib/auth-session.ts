// 会话清除、受信恢复等待与刷新单飞的公共入口。刷新单飞簇（跨标签页协调 /
// 传输 / 结果分类）拆至 ./auth-session-refresh，经下方再导出保持本模块
// 公共 API 面不变；其内部反向复用本文件的清除原语与 backend scope 解析。
import {
  AUTH_TOKEN_CHANGED_EVENT,
  clearStoredAuthTokens,
  getStoredAuthTokenSnapshot,
  getStoredAuthTokens,
  hasSessionRefresh,
  type StoredAuthTokens,
} from "~/lib/auth-tokens";
import { withAuthSessionMutationLock } from "~/lib/auth-session-mutation";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { normalizeBackendScope } from "~/lib/runtime-config-core";

export const AUTH_SESSION_EXPIRED_EVENT = "t2-auth-session-expired";
export const AUTH_TRUSTED_SESSION_RECOVERED_EVENT = "t2-auth-trusted-session-recovered";

export {
  refreshAccessTokenSingleFlight,
  AuthRefreshTerminalError,
} from "./auth-session-refresh";
export type {
  AuthRefreshPair,
  AuthRefreshRequester,
  AuthRefreshResult,
} from "./auth-session-refresh";

const AUTH_RECOVERY_WAIT_MS = 5_000;
let trustedSessionRecoveryGeneration = 0;

export function clearAuthSession(reason = "expired", backendPath?: string): Promise<void> {
  const resolvedBackendScope = resolveTokenBackendScope(backendPath);
  return withAuthSessionMutationLock(resolvedBackendScope, () => {
    clearAuthSessionWithinMutationLock(reason);
  });
}

/**
 * 清除存储令牌并向本文档广播过期事件；必须在会话互斥锁内调用。
 * 供本模块清除入口与 auth-session-refresh 的刷新失败路径共用。
 */
export function clearAuthSessionWithinMutationLock(reason: string): void {
  clearStoredAuthTokens();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_SESSION_EXPIRED_EVENT, { detail: { reason } }));
  }
}

/**
 * A request can receive its retry 401 after a sibling request has already
 * rotated this same session.  That old request must not erase the newer pair:
 * it has no evidence that the current credentials are invalid.
 */
export function clearAuthSessionIfRequestTokensCurrent(
  requestTokens: StoredAuthTokens,
  reason = "expired",
  backendPath?: string,
): Promise<boolean> {
  const resolvedBackendScope = resolveTokenBackendScope(backendPath);
  if (!requestTokens.accessToken) return Promise.resolve(false);
  return clearAuthSessionIfSnapshotCurrent(
    requestTokens,
    reason,
    resolvedBackendScope,
  );
}

/**
 * 仅当存储中的令牌快照与发起请求所持快照完全一致时才执行清除；
 * 供本模块与 auth-session-refresh 在互斥锁内复用。
 */
export function clearAuthSessionIfSnapshotCurrent(
  requestTokens: StoredAuthTokens,
  reason: string,
  resolvedBackendScope: string,
): Promise<boolean> {
  return withAuthSessionMutationLock(resolvedBackendScope, () => {
    const current = getStoredAuthTokenSnapshot();
    const expectedBackendScope = normalizeBackendScope(resolvedBackendScope);
    if (
      (current.backendScope && current.backendScope !== expectedBackendScope)
      || current.accessToken !== requestTokens.accessToken
      || current.refreshToken !== requestTokens.refreshToken
      || current.sessionId !== requestTokens.sessionId
      || current.tokenVersion !== requestTokens.tokenVersion
    ) {
      return false;
    }
    clearAuthSessionWithinMutationLock(reason);
    return true;
  });
}

export function getTrustedSessionRecoveryGeneration(): number {
  return trustedSessionRecoveryGeneration;
}

export function notifyTrustedSessionRecovered(): void {
  trustedSessionRecoveryGeneration += 1;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(AUTH_TRUSTED_SESSION_RECOVERED_EVENT));
  }
}

/**
 * A generic storage replacement can be a manual login for another account.
 * Only this document's completed trusted-device recovery may replay the
 * rejected request, and only once it has stored a new token pair.
 */
export function waitForTrustedSessionReplacement(
  requestTokens: StoredAuthTokens,
  recoveryGeneration: number,
  timeoutMs = AUTH_RECOVERY_WAIT_MS,
  backendPath?: string,
): Promise<boolean> {
  const hasReplacement = () => {
    const current = getStoredAuthTokens(resolveTokenBackendScope(backendPath));
    return Boolean(current.accessToken && hasSessionRefresh(current)) && (
      current.accessToken !== requestTokens.accessToken
      || current.refreshToken !== requestTokens.refreshToken
      || current.sessionId !== requestTokens.sessionId
      || current.tokenVersion !== requestTokens.tokenVersion
    );
  };
  const hasTrustedReplacement = () => (
    trustedSessionRecoveryGeneration > recoveryGeneration && hasReplacement()
  );
  if (hasTrustedReplacement()) return Promise.resolve(true);
  if (hasReplacement()) return Promise.resolve(false);
  if (typeof window === "undefined") return Promise.resolve(false);

  return new Promise((resolve) => {
    let settled = false;
    const scheduleTimeout = typeof window.setTimeout === "function"
      ? window.setTimeout.bind(window)
      : globalThis.setTimeout;
    const cancelTimeout = typeof window.clearTimeout === "function"
      ? window.clearTimeout.bind(window)
      : globalThis.clearTimeout;
    let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
    const finish = (recovered: boolean) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) cancelTimeout(timeout);
      window.removeEventListener(AUTH_TOKEN_CHANGED_EVENT, onChange);
      window.removeEventListener(AUTH_TRUSTED_SESSION_RECOVERED_EVENT, onChange);
      resolve(recovered);
    };
    const onChange = () => {
      if (hasTrustedReplacement()) finish(true);
      else if (hasReplacement()) finish(false);
    };
    timeout = scheduleTimeout(() => finish(false), timeoutMs);
    window.addEventListener(AUTH_TOKEN_CHANGED_EVENT, onChange);
    window.addEventListener(AUTH_TRUSTED_SESSION_RECOVERED_EVENT, onChange);
    // The replacement may have landed between the initial check and listener
    // registration in a fast local or trusted-device recovery.
    onChange();
  });
}

/**
 * 解析令牌操作的 backend 作用域：显式 backendPath 优先，其次当前快照归属，
 * 最后回退运行时配置；供清除入口与 auth-session-refresh 共用。
 */
export function resolveTokenBackendScope(backendPath?: string): string {
  return backendPath
    || getStoredAuthTokenSnapshot().backendScope
    || getRuntimeConfig().backendPath;
}
