import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { normalizeBackendPath } from "~/lib/runtime-config-core";

export type AccountOwnerIdentity = {
  backendPath: string | null | undefined;
  accountId: string | number | null | undefined;
};

export type AccountSessionIdentity = AccountOwnerIdentity & {
  sessionId: string | null | undefined;
};

export type AccountScopeIdentity = AccountSessionIdentity;

type AuthCredentialSignal = {
  accessToken: string;
  refreshToken: string;
};

/**
 * Zustand selector for components whose key is a server-session boundary.
 * Credential changes make the store re-evaluate this selector, while its
 * returned value stays stable across same-session token rotation.
 */
export function selectCurrentAuthSessionId(_state: AuthCredentialSignal): string {
  return getStoredAuthTokens().sessionId;
}

/**
 * One authenticated client-data boundary. Access/refresh tokens and their
 * rotation counter are deliberately excluded: credentials may rotate inside
 * one durable server session without changing ownership.
 */
export function createAccountOwnerKey(identity: AccountOwnerIdentity): string {
  const backendPath = normalizeBackendPath(identity.backendPath);
  const accountId = String(identity.accountId ?? "").trim();
  if (!backendPath || !accountId) return "";
  return JSON.stringify([backendPath, accountId]);
}

/**
 * Transient request/data-view boundary. Access and refresh tokens are
 * deliberately excluded because they rotate inside the same server session.
 */
export function createAccountSessionKey(identity: AccountSessionIdentity): string {
  const ownerKey = createAccountOwnerKey(identity);
  const sessionId = String(identity.sessionId ?? "").trim();
  if (!ownerKey || !sessionId) return "";
  const [backendPath, accountId] = JSON.parse(ownerKey) as [string, string];
  return JSON.stringify([backendPath, accountId, sessionId]);
}

export function currentAccountScopeKey(
  backendPath: string | null | undefined,
  accountId: string | number | null | undefined,
): string {
  return createAccountSessionKey({
    backendPath,
    accountId,
    sessionId: getStoredAuthTokens().sessionId,
  });
}

export function accountScopedCacheKey(namespace: string, identity: AccountOwnerIdentity): string {
  const scopeKey = createAccountOwnerKey(identity);
  const normalizedNamespace = String(namespace || "").trim();
  if (!normalizedNamespace || !scopeKey) return "";
  return `${normalizedNamespace}:${encodeURIComponent(scopeKey)}`;
}
