import { getRuntimeConfig, isClient } from "~/lib/runtime-config";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { isNativeGame } from "./native-game-runtime";
import {
  AUTH_TOKEN_BLOB_VERSION,
  parseAuthTokenBlob,
  parseBackendScopedAuthTokenBlob,
} from "~/lib/auth-token-blob-core.mjs";

export const AUTH_TOKEN_BLOB_STORAGE_KEY = "t2_auth_session_v2";
export const AUTH_TOKEN_CHANGED_EVENT = "t2-auth-token-changed";
export const AUTH_CREDENTIALS_ROTATED_EVENT = "t2-auth-credentials-rotated";
export const AUTH_SESSION_CHANGED_EVENT = "t2-auth-session-changed";

type StoredAuthTokenBlob = {
  version: 2;
  tokenVersion: number;
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  backendScope: string;
};

export type StoredAuthTokens = {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  tokenVersion: number;
};

export type StoredAuthTokenSnapshot = StoredAuthTokens & {
  backendScope: string;
};

type StoredAuthTokenCommitHooks = {
  beforeChangeEvents?: () => void;
};

let nativeTokenBlob: StoredAuthTokenBlob | null = null;
let nativeTokenVersion = 0;

const EMPTY_TOKENS: StoredAuthTokens = {
  accessToken: "",
  refreshToken: "",
  sessionId: "",
  tokenVersion: 0,
};

const EMPTY_TOKEN_SNAPSHOT: StoredAuthTokenSnapshot = {
  ...EMPTY_TOKENS,
  backendScope: "",
};

export function getStoredAuthTokens(
  backendPath = getRuntimeConfig().backendPath,
): StoredAuthTokens {
  if (!isClient()) return { ...EMPTY_TOKENS };
  const blob = readTokenBlob();
  const backendScope = normalizeBackendScope(backendPath);
  if (!blob || !backendScope || blob.backendScope !== backendScope) {
    return { ...EMPTY_TOKENS };
  }
  return toStoredTokens(blob);
}

export function getStoredAuthTokenSnapshot(): StoredAuthTokenSnapshot {
  if (!isClient()) return { ...EMPTY_TOKEN_SNAPSHOT };
  const blob = readTokenBlob();
  return blob ? toStoredTokenSnapshot(blob) : { ...EMPTY_TOKEN_SNAPSHOT, tokenVersion: isNativeGame() ? nativeTokenVersion : 0 };
}

export function storedAuthTokenSnapshotBelongsToBackend(
  snapshot: StoredAuthTokenSnapshot,
  backendPath: string,
): boolean {
  const backendScope = normalizeBackendScope(backendPath);
  return Boolean(backendScope && snapshot.backendScope === backendScope);
}

export function setStoredAuthTokens(
  tokens: Partial<Pick<StoredAuthTokens, "accessToken" | "refreshToken" | "sessionId">>,
  backendPath = getRuntimeConfig().backendPath,
  hooks: StoredAuthTokenCommitHooks = {},
): StoredAuthTokens {
  const backendScope = normalizeBackendScope(backendPath);
  if (!backendScope) {
    throw new Error("authenticated credentials require a resolved backend scope");
  }
  if (!isClient()) {
    return {
      accessToken: tokens.accessToken || "",
      refreshToken: tokens.refreshToken || "",
      sessionId: tokens.sessionId || "",
      tokenVersion: 1,
    };
  }
  const currentBlob = readTokenBlob();
  const current = currentBlob?.backendScope === backendScope
    ? toStoredTokens(currentBlob)
    : { ...EMPTY_TOKENS };
  const native = isNativeGame();
  const blob: StoredAuthTokenBlob = {
    version: AUTH_TOKEN_BLOB_VERSION,
    tokenVersion: native ? ++nativeTokenVersion : current.tokenVersion + 1,
    accessToken: tokens.accessToken ?? current.accessToken,
    refreshToken: native ? tokens.refreshToken ?? current.refreshToken : "",
    sessionId: tokens.sessionId ?? current.sessionId,
    backendScope,
  };
  if (native) {
    nativeTokenBlob = blob;
  } else {
    const { refreshToken: _, ...session } = blob;
    localStorage.setItem(AUTH_TOKEN_BLOB_STORAGE_KEY, JSON.stringify(session));
  }
  const sessionChanged = (
    currentBlob?.backendScope !== backendScope
    || current.sessionId !== blob.sessionId
  );
  hooks.beforeChangeEvents?.();
  window.dispatchEvent(new Event(AUTH_TOKEN_CHANGED_EVENT));
  window.dispatchEvent(new Event(
    sessionChanged ? AUTH_SESSION_CHANGED_EVENT : AUTH_CREDENTIALS_ROTATED_EVENT,
  ));
  return toStoredTokens(blob);
}

export function clearStoredAuthTokens(): void {
  if (!isClient()) return;
  nativeTokenBlob = null;
  if (isNativeGame()) nativeTokenVersion++;
  else localStorage.removeItem(AUTH_TOKEN_BLOB_STORAGE_KEY);
  window.dispatchEvent(new Event(AUTH_TOKEN_CHANGED_EVENT));
  window.dispatchEvent(new Event(AUTH_SESSION_CHANGED_EVENT));
}

/**
 * Low-level cleanup for callers already holding the origin-wide auth
 * session mutation lock. Credential getters stay read-only so a stale invalid
 * snapshot can never delete a valid blob committed by another tab.
 */
export function discardUnusableStoredAuthTokensWithinMutationLock(): void {
  if (!isClient()) return;
  const raw = localStorage.getItem(AUTH_TOKEN_BLOB_STORAGE_KEY);
  if (raw && (isNativeGame() || !browserSessionBlob(parseAuthTokenBlob(raw, normalizeBackendScope)))) {
    localStorage.removeItem(AUTH_TOKEN_BLOB_STORAGE_KEY);
  }
}

/** Parse a storage-event value without touching shared storage. */
export function parseStoredAuthTokens(
  raw: string | null,
  backendPath = getRuntimeConfig().backendPath,
): StoredAuthTokens | null {
  const blob = parseBackendScopedAuthTokenBlob(
    raw,
    backendPath,
    normalizeBackendScope,
  );
  return browserSessionBlob(blob) ? toStoredTokens(blob) : null;
}

function readTokenBlob(): StoredAuthTokenBlob | null {
  if (isNativeGame()) return nativeTokenBlob;
  const raw = localStorage.getItem(AUTH_TOKEN_BLOB_STORAGE_KEY);
  const blob = parseAuthTokenBlob(raw, normalizeBackendScope);
  return browserSessionBlob(blob) ? blob : null;
}

function browserSessionBlob(blob: StoredAuthTokenBlob | null): blob is StoredAuthTokenBlob {
  return Boolean(blob?.sessionId && !blob.refreshToken);
}

export function hasSessionRefresh(tokens: Pick<StoredAuthTokens, "refreshToken" | "sessionId">): boolean {
  return Boolean(isNativeGame() ? tokens.refreshToken : tokens.sessionId);
}

function toStoredTokens(blob: StoredAuthTokenBlob): StoredAuthTokens {
  return {
    accessToken: blob.accessToken,
    refreshToken: blob.refreshToken,
    sessionId: blob.sessionId,
    tokenVersion: blob.tokenVersion,
  };
}

function toStoredTokenSnapshot(blob: StoredAuthTokenBlob): StoredAuthTokenSnapshot {
  return {
    ...toStoredTokens(blob),
    backendScope: blob.backendScope,
  };
}
