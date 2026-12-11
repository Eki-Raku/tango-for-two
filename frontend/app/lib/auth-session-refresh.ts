// 访问令牌刷新单飞簇：跨标签页协调（Web Locks / BroadcastChannel / 存储租约）、
// 刷新请求传输与结果分类。自 auth-session.ts 连续拆出；公共 API 经 auth-session.ts
// 再导出，消费方 import 面不变。会话清除与受信恢复原语从 auth-session.ts 反向
// 导入（仅调用期使用，无模块初始化期依赖，循环 import 安全）。
import {
  getStoredAuthTokenSnapshot,
  getStoredAuthTokens,
  hasSessionRefresh,
  setStoredAuthTokens,
  storedAuthTokenSnapshotBelongsToBackend,
  type StoredAuthTokens,
} from "~/lib/auth-tokens";
import { withAuthSessionMutationLock } from "~/lib/auth-session-mutation";
import {
  clearAuthSessionIfSnapshotCurrent,
  clearAuthSessionWithinMutationLock,
  resolveTokenBackendScope,
} from "~/lib/auth-session";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { refreshAndroidSession, usesAndroidNativeSession } from "~/lib/android-native-session";
import { refreshNativeGameSession } from "~/lib/native-game-auth";
import { isNativeGame } from "~/lib/native-game-runtime";

export type AuthRefreshResult =
  | "refreshed"
  | "session-replaced"
  | "terminal-failure"
  | "transient-failure";
export type AuthRefreshPair = {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
};
export type AuthRefreshRequester = (
  backendPath: string,
  refreshToken: string,
  sessionId?: string,
) => Promise<AuthRefreshPair>;

type RefreshEnvelope = {
  code?: number;
  data?: {
    access_token?: string;
    refresh_token?: string;
    refresh_cookie?: boolean;
    session_id?: string;
    error_code?: string;
  } | null;
};

type CrossTabLockManager = {
  request<T>(
    name: string,
    options: { mode: "exclusive" },
    callback: () => Promise<T>,
  ): Promise<T>;
};

/**
 * 刷新被服务端终态拒绝（令牌作废 / 格式不完整）时抛出；
 * 与网络类瞬态失败区分，调用方据此走清除会话而非重试。
 */
export class AuthRefreshTerminalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthRefreshTerminalError";
  }
}

const refreshPromises = new Map<string, Promise<AuthRefreshResult>>();
const REFRESH_LEASE_STORAGE_KEY_PREFIX = "t2-auth-refresh-lease-v2";
const REFRESH_LEASE_TTL_MS = 12_000;
const REFRESH_LEASE_POLL_MS = 80;
const REFRESH_REQUEST_TIMEOUT_MS = 12_000;
const REFRESH_COORDINATION_WINDOW_MS = 40;

type RefreshLease = { owner: string; expiresAt: number };

async function requestRefreshToken(backendPath: string, refreshToken: string, sessionId?: string): Promise<AuthRefreshPair> {
  if (usesAndroidNativeSession() && backendPath.startsWith("https://")) {
    try { return await refreshAndroidSession(backendPath, refreshToken); }
    catch (error) {
      if (String(error) === "native_auth_terminal") throw new AuthRefreshTerminalError("refresh token rejected");
      throw error;
    }
  }
  if (isNativeGame() && backendPath.startsWith("https://")) {
    try { return await refreshNativeGameSession(backendPath, refreshToken); }
    catch (error) {
      if (String(error) === "native_auth_terminal" || String(error) === "native_realtime_forbidden") {
        throw new AuthRefreshTerminalError("refresh token rejected");
      }
      throw error;
    }
  }
  const controller = new AbortController();
  const browser = !isNativeGame();
  const timeout = setTimeout(() => controller.abort(), REFRESH_REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${backendPath}/api/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(browser && { "X-T2-Browser-Session": "1" }) },
      cache: "no-store",
      credentials: browser ? "include" : "omit",
      redirect: "error",
      body: JSON.stringify(browser ? { session_id: sessionId } : { refresh_token: refreshToken }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  let payload: RefreshEnvelope;
  try {
    payload = await response.json() as RefreshEnvelope;
  } catch {
    throw new Error(`refresh response was not JSON (${response.status})`);
  }

  const errorCode = String(payload.data?.error_code || "");
  if (!response.ok || payload.code !== 200) {
    if (["AUTH-1001", "AUTH-1002", "AUTH-1003", "AUTH-1017", "AUTH-1018"].includes(errorCode)) {
      throw new AuthRefreshTerminalError("refresh token rejected");
    }
    throw new Error(`refresh request failed (${response.status})`);
  }

  const result = {
    accessToken: String(payload.data?.access_token || "").trim(),
    refreshToken: browser ? "" : String(payload.data?.refresh_token || "").trim(),
    sessionId: String(payload.data?.session_id || "").trim(),
  };
  if (!result.accessToken || !hasSessionRefresh(result) || !result.sessionId
    || (browser && (payload.data?.refresh_cookie !== true || result.sessionId !== sessionId))) {
    throw new Error("refresh response did not include the requested session");
  }
  return result;
}

/**
 * 刷新访问令牌的单飞入口：同一 backend+会话+令牌版本的并发请求共享一次网络刷新。
 * 依次尝试 Web Locks、BroadcastChannel 竞选与 localStorage 租约三种跨标签页协调；
 * 令牌在等待期间已被他方替换时返回 `session-replaced`，由调用方重放或退出。
 */
export function refreshAccessTokenSingleFlight(
  backendPath: string,
  requestRefresh: AuthRefreshRequester = requestRefreshToken,
): Promise<AuthRefreshResult> {
  const snapshot = getStoredAuthTokens(backendPath);
  if (!hasSessionRefresh(snapshot)) {
    const unscopedSnapshot = getStoredAuthTokenSnapshot();
    if (
      hasSessionRefresh(unscopedSnapshot)
      && !storedAuthTokenSnapshotBelongsToBackend(unscopedSnapshot, backendPath)
    ) {
      return Promise.resolve("session-replaced");
    }
    return clearAuthSessionIfSnapshotCurrent(
      snapshot,
      "missing-refresh-token",
      resolveTokenBackendScope(backendPath),
    ).then((cleared) => cleared ? "terminal-failure" : "session-replaced");
  }
  const refreshScope = createRefreshScope(backendPath, snapshot);
  if (!refreshScope) return Promise.resolve("transient-failure");
  const existing = refreshPromises.get(refreshScope);
  if (existing) return existing;

  const refreshPromise = coordinateRefresh(
    backendPath,
    snapshot,
    requestRefresh,
    refreshScope,
  )
    .finally(() => {
      if (refreshPromises.get(refreshScope) === refreshPromise) {
        refreshPromises.delete(refreshScope);
      }
    });
  refreshPromises.set(refreshScope, refreshPromise);
  return refreshPromise;
}

function createRefreshScope(backendPath: string, snapshot: StoredAuthTokens): string {
  const backendScope = normalizeBackendScope(backendPath);
  if (!backendScope) return "";
  return `${backendScope}|${snapshot.sessionId}|${snapshot.tokenVersion}`;
}

async function coordinateRefresh(
  backendPath: string,
  snapshot: StoredAuthTokens,
  requestRefresh: AuthRefreshRequester,
  refreshScope: string,
): Promise<AuthRefreshResult> {
  const locks = getCrossTabLocks();
  if (!locks) return refreshWithBroadcastChannel(backendPath, snapshot, requestRefresh, refreshScope);

  try {
    return await locks.request(`t2-auth-refresh-v2:${refreshScope}`, { mode: "exclusive" }, () =>
      refreshWithinExclusiveSection(backendPath, snapshot, requestRefresh),
    );
  } catch {
    return "transient-failure";
  }
}

type RefreshCoordinationMessage = {
  kind: "refresh-intent" | "refresh-owner" | "refresh-heartbeat" | "refresh-succeeded" | "refresh-transient-failed" | "refresh-terminal-failed" | "refresh-session-replaced";
  tabId: string;
  sessionId: string;
  tokenVersion: number;
  backendScope: string;
};

let refreshTabId = "";

function getRefreshTabId(): string {
  if (refreshTabId) return refreshTabId;
  // sessionStorage is cloned by several browsers when a tab is duplicated.
  // A coordination identity belongs to this JS document, never to storage.
  try {
    refreshTabId = `tab-${crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`}`;
    return refreshTabId;
  } catch {
    refreshTabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return refreshTabId;
  }
}

function getRefreshBroadcastChannel(refreshScope: string): BroadcastChannel | null {
  // Do not accidentally use Node's process-global BroadcastChannel in SSR or
  // tests: cross-document coordination is a browser capability.
  const BrowserBroadcastChannel = typeof window !== "undefined"
    ? (window as Window & typeof globalThis).BroadcastChannel
    : undefined;
  if (typeof BrowserBroadcastChannel === "undefined") return null;
  try {
    return new BrowserBroadcastChannel(`t2-auth-refresh-v2:${refreshScope}`);
  } catch {
    return null;
  }
}

async function refreshWithBroadcastChannel(
  backendPath: string,
  snapshot: StoredAuthTokens,
  requestRefresh: AuthRefreshRequester,
  refreshScope: string,
): Promise<AuthRefreshResult> {
  const channel = getRefreshBroadcastChannel(refreshScope);
  if (!channel) return refreshWithStorageLease(backendPath, snapshot, requestRefresh, refreshScope);
  const tabId = getRefreshTabId();
  const contenders = new Set<string>([tabId]);
  const backendScope = normalizeBackendScope(backendPath);
  const matchesSnapshot = (message: RefreshCoordinationMessage) =>
    message.backendScope === backendScope
    && message.sessionId === snapshot.sessionId
    && message.tokenVersion === snapshot.tokenVersion;
  const onMessage = (event: MessageEvent<RefreshCoordinationMessage>) => {
    const message = event.data;
    if (!message || !matchesSnapshot(message)) return;
    if (message.kind === "refresh-intent" || message.kind === "refresh-owner") contenders.add(message.tabId);
  };
  channel.addEventListener("message", onMessage);
  const messageBase = {
    tabId,
    sessionId: snapshot.sessionId,
    tokenVersion: snapshot.tokenVersion,
    backendScope,
  };
  channel.postMessage({ ...messageBase, kind: "refresh-intent" } satisfies RefreshCoordinationMessage);
  await new Promise<void>((resolve) => setTimeout(resolve, REFRESH_COORDINATION_WINDOW_MS));
  const owner = [...contenders].sort()[0];
  if (owner === tabId) {
    channel.postMessage({ ...messageBase, kind: "refresh-owner" } satisfies RefreshCoordinationMessage);
    const heartbeat = window.setInterval(() => {
      channel.postMessage({ ...messageBase, kind: "refresh-heartbeat" } satisfies RefreshCoordinationMessage);
    }, Math.floor(REFRESH_LEASE_TTL_MS / 3));
    try {
      const result = await refreshWithinExclusiveSection(backendPath, snapshot, requestRefresh);
      const kind: RefreshCoordinationMessage["kind"] = result === "refreshed"
        ? "refresh-succeeded"
        : result === "terminal-failure"
          ? "refresh-terminal-failed"
          : result === "session-replaced"
            ? "refresh-session-replaced"
            : "refresh-transient-failed";
      channel.postMessage({ ...messageBase, kind } satisfies RefreshCoordinationMessage);
      return result;
    } finally {
      window.clearInterval(heartbeat);
      channel.removeEventListener("message", onMessage);
      channel.close();
    }
  }
  return await new Promise<AuthRefreshResult>((resolve) => {
    const timeout = setTimeout(() => finish("transient-failure"), REFRESH_REQUEST_TIMEOUT_MS + 500);
    const waitForOwner = (event: MessageEvent<RefreshCoordinationMessage>) => {
      const message = event.data;
      if (!message || !matchesSnapshot(message) || message.tabId === tabId) return;
      if (message.kind === "refresh-owner" || message.kind === "refresh-heartbeat") {
        return;
      }
      if (message.kind === "refresh-succeeded") {
        const replacement = classifyScopedTokenReplacement(backendPath, snapshot);
        finish(replacement === "refreshed" ? "refreshed" : "transient-failure");
      } else if (message.kind === "refresh-terminal-failed") finish("terminal-failure");
      else if (message.kind === "refresh-session-replaced") finish("session-replaced");
      else if (message.kind === "refresh-transient-failed") finish("transient-failure");
    };
    const finish = (result: AuthRefreshResult) => {
      clearTimeout(timeout);
      channel.removeEventListener("message", onMessage);
      channel.removeEventListener("message", waitForOwner);
      channel.close();
      resolve(result);
    };
    channel.addEventListener("message", waitForOwner);
  });
}

async function refreshWithStorageLease(
  backendPath: string,
  snapshot: StoredAuthTokens,
  requestRefresh: AuthRefreshRequester,
  refreshScope: string,
): Promise<AuthRefreshResult> {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return refreshWithinExclusiveSection(backendPath, snapshot, requestRefresh);
  }
  const leaseStorageKey = `${REFRESH_LEASE_STORAGE_KEY_PREFIX}:${refreshScope}`;
  const owner = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  while (true) {
    const replacement = classifyScopedTokenReplacement(backendPath, snapshot);
    if (replacement) return replacement;
    const now = Date.now();
    const lease = readRefreshLease(leaseStorageKey);
    if (!lease || lease.expiresAt <= now) {
      const candidate: RefreshLease = { owner, expiresAt: now + REFRESH_LEASE_TTL_MS };
      try {
        localStorage.setItem(leaseStorageKey, JSON.stringify(candidate));
      } catch {
        return refreshWithinExclusiveSection(backendPath, snapshot, requestRefresh);
      }
      if (readRefreshLease(leaseStorageKey)?.owner === owner) {
        // A second observation after yielding prevents two near-simultaneous
        // writers from both treating a best-effort localStorage lease as CAS.
        await Promise.resolve();
        if (readRefreshLease(leaseStorageKey)?.owner !== owner) continue;
        const setLeaseInterval = typeof window.setInterval === "function"
          ? window.setInterval.bind(window)
          : globalThis.setInterval;
        const clearLeaseInterval = typeof window.clearInterval === "function"
          ? window.clearInterval.bind(window)
          : globalThis.clearInterval;
        const renewal = setLeaseInterval(() => {
          const activeLease = readRefreshLease(leaseStorageKey);
          if (activeLease?.owner === owner) {
            localStorage.setItem(
              leaseStorageKey,
              JSON.stringify({ owner, expiresAt: Date.now() + REFRESH_LEASE_TTL_MS }),
            );
          }
        }, Math.floor(REFRESH_LEASE_TTL_MS / 3));
        try {
          return await refreshWithinExclusiveSection(backendPath, snapshot, requestRefresh);
        } finally {
          clearLeaseInterval(renewal);
          if (readRefreshLease(leaseStorageKey)?.owner === owner) {
            localStorage.removeItem(leaseStorageKey);
          }
        }
      }
      continue;
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, REFRESH_LEASE_POLL_MS));
  }
}

function readRefreshLease(storageKey: string): RefreshLease | null {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || "") as Partial<RefreshLease>;
    const owner = String(value.owner || "");
    const expiresAt = Number(value.expiresAt);
    return owner && Number.isFinite(expiresAt) ? { owner, expiresAt } : null;
  } catch {
    return null;
  }
}

async function refreshWithinExclusiveSection(
  backendPath: string,
  snapshot: StoredAuthTokens,
  requestRefresh: AuthRefreshRequester,
): Promise<AuthRefreshResult> {
    const current = getStoredAuthTokens(backendPath);
    const beforeRequestReplacement = classifyScopedTokenReplacement(backendPath, snapshot);
    if (beforeRequestReplacement) {
      return beforeRequestReplacement;
    }
    if (!hasSessionRefresh(current)) {
      const cleared = await clearAuthSessionIfSnapshotCurrent(
        current,
        "missing-refresh-token-after-lock",
        resolveTokenBackendScope(backendPath),
      );
      return cleared ? "terminal-failure" : "session-replaced";
    }

    try {
      const pair = await requestRefresh(backendPath, current.refreshToken, current.sessionId);
      return await withAuthSessionMutationLock(backendPath, () => {
        const afterRequestReplacement = classifyScopedTokenReplacement(backendPath, current);
        if (afterRequestReplacement) {
          return afterRequestReplacement;
        }
        setStoredAuthTokens(pair, backendPath);
        return "refreshed";
      });
    } catch (error) {
      if (error instanceof AuthRefreshTerminalError) {
        try {
          return await withAuthSessionMutationLock(backendPath, () => {
            const afterRequestReplacement = classifyScopedTokenReplacement(backendPath, current);
            if (afterRequestReplacement) return afterRequestReplacement;
            clearAuthSessionWithinMutationLock("refresh-rejected");
            return "terminal-failure";
          });
        } catch {
          return "transient-failure";
        }
      }
      const afterRequestReplacement = classifyScopedTokenReplacement(backendPath, current);
      if (afterRequestReplacement) return afterRequestReplacement;
      return "transient-failure";
    }
}

function classifyScopedTokenReplacement(
  backendPath: string,
  requestSnapshot: StoredAuthTokens,
): AuthRefreshResult | null {
  const replacement = classifyTokenReplacement(
    requestSnapshot,
    getStoredAuthTokens(backendPath),
  );
  if (replacement !== "terminal-failure") return replacement;
  const unscopedSnapshot = getStoredAuthTokenSnapshot();
  if (
    unscopedSnapshot.accessToken
    && hasSessionRefresh(unscopedSnapshot)
    && !storedAuthTokenSnapshotBelongsToBackend(unscopedSnapshot, backendPath)
  ) {
    return "session-replaced";
  }
  return replacement;
}

function classifyTokenReplacement(
  requestSnapshot: StoredAuthTokens,
  latest: StoredAuthTokens,
): AuthRefreshResult | null {
  if (
    latest.tokenVersion === requestSnapshot.tokenVersion
    && latest.sessionId === requestSnapshot.sessionId
    && latest.refreshToken === requestSnapshot.refreshToken
  ) {
    return null;
  }
  if (!latest.accessToken || !hasSessionRefresh(latest)) {
    return "terminal-failure";
  }
  // Only another rotation of the same explicit v2 session may replay the
  // original request. An unidentified session cannot safely replay it.
  if (requestSnapshot.sessionId && latest.sessionId === requestSnapshot.sessionId) {
    return "refreshed";
  }
  return "session-replaced";
}

function getCrossTabLocks(): CrossTabLockManager | null {
  if (typeof navigator === "undefined") return null;
  const locks = (navigator as Navigator & { locks?: CrossTabLockManager }).locks;
  return locks && typeof locks.request === "function" ? locks : null;
}
