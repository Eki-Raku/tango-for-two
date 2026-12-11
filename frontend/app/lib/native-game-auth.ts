import { invoke } from "@tauri-apps/api/core";
import type { AuthUserProfile } from "~/lib/api/auth";
import { getStoredAuthTokenSnapshot, setStoredAuthTokens, type StoredAuthTokens } from "./auth-tokens";
import { withAuthSessionMutationLock } from "./auth-session-mutation";
import { isNativeGame } from "./native-game-runtime";
import { normalizeBackendScope } from "./runtime-config-core";

type NativeScope = { backendScope: string; accountId: string; sessionId: string };
type NativeStatus = { generation: number; scope: NativeScope | null; pendingClearScope?: NativeScope | null; trustedVersion?: string | null };
type NativeCredentials = NativeScope & Pick<StoredAuthTokens, "accessToken" | "refreshToken"> & {
  generation: number;
  credentialRevision: number;
};

export type NativeGameSessionScope = Pick<NativeScope, "backendScope" | "sessionId">;
let logoutScope: NativeGameSessionScope | null = null;

export function fenceNativeGameSession(scope: NativeGameSessionScope): void {
  logoutScope = { backendScope: scope.backendScope, sessionId: scope.sessionId };
}

export function isNativeGameSessionFenced(scope: NativeGameSessionScope): boolean {
  return logoutScope?.backendScope === scope.backendScope && logoutScope.sessionId === scope.sessionId;
}

const PROFILE_KEY = "t2-native-profile-label-v1";
let pending = Promise.resolve<void>(undefined);

function currentScopeMatches(scope: Pick<NativeScope, "backendScope" | "sessionId">): boolean {
  const current = getStoredAuthTokenSnapshot();
  return current.backendScope === scope.backendScope && current.sessionId === scope.sessionId && !isNativeGameSessionFenced(scope);
}

function serialized<T>(run: () => Promise<T>): Promise<T> {
  const next = pending.then(run);
  pending = next.then(() => {}, () => {});
  return next;
}

export function waitForNativeGameSession(): Promise<void> {
  return pending;
}

export async function readNativeTrustVersion(backendPath: string): Promise<string> {
  if (!isNativeGame() || !normalizeBackendScope(backendPath).startsWith("https://")) return "";
  const { trustedVersion } = await invoke<NativeStatus>("native_auth_status");
  return trustedVersion ?? "";
}

export async function restoreNativeGameCredentials(backendPath: string): Promise<void> {
  if (!isNativeGame()) return;
  const backendScope = normalizeBackendScope(backendPath);
  if (!backendScope.startsWith("https://")) return;
  await serialized(async () => {
    const before = getStoredAuthTokenSnapshot();
    const restored = await invoke<NativeCredentials | null>("native_auth_restore_credentials");
    if (!restored || restored.backendScope !== backendScope || !restored.accessToken || !restored.refreshToken
      || isNativeGameSessionFenced(restored)
      || (before.sessionId && before.sessionId !== restored.sessionId)) return;
    await withAuthSessionMutationLock(backendScope, () => {
      const current = getStoredAuthTokenSnapshot();
      if (current.backendScope !== before.backendScope || current.sessionId !== before.sessionId
        || current.tokenVersion !== before.tokenVersion) return;
      setStoredAuthTokens(restored, backendScope);
    });
  });
}

/** Called after a successful cloud identity request. Never stores bearer tokens in the WebView. */
export function rememberNativeGameProfile(backendPath: string, user: AuthUserProfile): Promise<void> {
  const credentials = getStoredAuthTokenSnapshot();
  if (!isNativeGame() || !credentials.sessionId || credentials.backendScope !== normalizeBackendScope(backendPath)
    || !credentials.backendScope.startsWith("https://")) return Promise.resolve();
  return serialized(async () => {
    if (!currentScopeMatches(credentials)) return;
    let status = await invoke<NativeStatus>("native_auth_status");
    if (!currentScopeMatches(credentials)) return;
    const previous = status.scope ?? status.pendingClearScope;
    if (previous && !currentScopeMatches(previous)) {
      await invalidateMatchingNativeStatus(status, previous);
      status = await invoke<NativeStatus>("native_auth_status");
      if (!currentScopeMatches(credentials)) return;
    }
    if (user.account_status !== "active" || !user.is_active) {
      await invalidateMatchingNativeStatus(status, credentials);
      return;
    }
    const synchronize = (generation: number) => invoke<NativeStatus>("native_auth_synchronize", {
      generation,
      credentials: {
        backendScope: credentials.backendScope, sessionId: credentials.sessionId,
        accessToken: credentials.accessToken, refreshToken: credentials.refreshToken,
      },
    });
    const view = await synchronize(status.generation).catch(async (error: unknown) => {
      // Android notification setup can install the same session while its cloud verification runs.
      if (String(error) !== "native_session_replaced" || !/Android/i.test(navigator.userAgent)
        || !currentScopeMatches(credentials)) throw error;
      const latest = await invoke<NativeStatus>("native_auth_status");
      if (!currentScopeMatches(credentials) || latest.generation !== status.generation + 1
        || latest.pendingClearScope || (latest.scope && !currentScopeMatches(latest.scope))) throw error;
      return synchronize(latest.generation);
    });
    if (!currentScopeMatches(credentials)) {
      await invalidateMatchingNativeStatus(view, credentials);
      return;
    }
    if (view.scope?.accountId === user.user_id && view.scope.backendScope === credentials.backendScope
      && view.scope.sessionId === credentials.sessionId) {
      try { localStorage.setItem(PROFILE_KEY, JSON.stringify({ ...view.scope, name: user.user_name })); }
      catch { /* Native identity remains usable without a display label. */ }
    }
  });
}

export async function readNativeGameProfile(backendPath: string, sessionId: string): Promise<AuthUserProfile | null> {
  if (!isNativeGame() || !sessionId) return null;
  const backendScope = normalizeBackendScope(backendPath);
  const expected = { backendScope, sessionId };
  if (!currentScopeMatches(expected)) return null;
  const { scope } = await invoke<NativeStatus>("native_auth_status");
  if (!scope || scope.backendScope !== backendScope || scope.sessionId !== sessionId || !currentScopeMatches(expected)) return null;
  let name = "";
  try {
    const label = JSON.parse(localStorage.getItem(PROFILE_KEY) || "null");
    if (label?.backendScope === scope.backendScope && label?.sessionId === scope.sessionId
      && label?.accountId === scope.accountId && typeof label?.name === "string") name = label.name;
  } catch { /* Missing presentation cache cannot affect identity. */ }
  return {
    user_id: scope.accountId, user_name: name,
    email: null, phone: null, gender: null, role: "", account_status: "active",
    is_verified: true, is_active: true, theme: "graphite", theme_accent: "graphite",
    role_id: null, backend_path: null, avatar_url: null, chat_background_url: null,
    user_timezone: null, display_timezone: null, created_at: null, last_login_at: null,
  };
}

async function invalidateMatchingNativeStatus(status: NativeStatus, expected: Pick<NativeScope, "backendScope" | "sessionId">) {
  const target = status.scope ?? status.pendingClearScope;
  if (target?.backendScope !== expected.backendScope || target.sessionId !== expected.sessionId) return;
  await invoke("native_auth_invalidate", {
    generation: status.generation, backendScope: expected.backendScope, sessionId: expected.sessionId,
  });
  try {
    const label = JSON.parse(localStorage.getItem(PROFILE_KEY) || "null");
    if (label?.backendScope === expected.backendScope && label?.sessionId === expected.sessionId) localStorage.removeItem(PROFILE_KEY);
  } catch { /* The cache confers no login or access. */ }
}

export function invalidateNativeGameSession(expected: NativeGameSessionScope = getStoredAuthTokenSnapshot()): Promise<void> {
  if (!isNativeGame() || !expected.backendScope.startsWith("https://") || !expected.sessionId) return Promise.resolve();
  return serialized(async () => {
    const invalidate = async () => invalidateMatchingNativeStatus(await invoke<NativeStatus>("native_auth_status"), expected);
    try { await invalidate(); }
    catch (error) {
      if (String(error) !== "native_session_replaced") throw error;
      // Android realtime may advance generation before this scoped deletion enters native.
      await invalidate();
    }
  });
}

export async function refreshNativeGameSession(backendPath: string, refreshToken: string): Promise<Pick<StoredAuthTokens, "accessToken" | "refreshToken" | "sessionId">> {
  const before = getStoredAuthTokenSnapshot();
  const status = await invoke<NativeStatus>("native_auth_status");
  if (before.backendScope !== normalizeBackendScope(backendPath) || before.refreshToken !== refreshToken
    || status.scope?.backendScope !== before.backendScope || status.scope.sessionId !== before.sessionId || !currentScopeMatches(before)) {
    throw new Error("native_session_replaced");
  }
  const refreshed = await invoke<NativeStatus>("native_auth_refresh", {
    generation: status.generation, backendScope: before.backendScope, sessionId: before.sessionId,
  });
  const credentials = await invoke<NativeCredentials | null>("native_auth_restore_credentials");
  if (!credentials || credentials.backendScope !== before.backendScope || credentials.sessionId !== before.sessionId
    || credentials.generation !== refreshed.generation || !currentScopeMatches(before)) {
    throw new Error("native_session_replaced");
  }
  return credentials;
}
