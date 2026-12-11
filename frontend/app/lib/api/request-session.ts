import {
  clearAuthSessionIfRequestTokensCurrent,
  getTrustedSessionRecoveryGeneration,
  waitForTrustedSessionReplacement,
  type AuthRefreshResult,
} from "~/lib/auth-session";
import {
  getStoredAuthTokens,
  storedAuthTokenSnapshotBelongsToBackend,
  type StoredAuthTokenSnapshot,
} from "~/lib/auth-tokens";
import { getDeviceContext, getTrustedCredential } from "~/lib/device-identity";

export type FetchOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  body?: unknown;
  backendPath?: string;
  skipAuth?: boolean;
  browserSession?: boolean;
  signal?: AbortSignal;
  reauthToken?: string;
  expectedSessionId?: string;
  nativeAccountExportRetry?: boolean;
};

export class RequestSessionMismatchError extends Error {
  constructor() {
    super("request session is no longer current");
    this.name = "RequestSessionMismatchError";
  }
}

export function attachDeviceHeader(headers: Record<string, string>): void {
  const deviceId = getDeviceContext().device_id;
  if (deviceId) {
    headers["X-T2-Device-Id"] = deviceId;
  }
}

export function assertExpectedSession(
  requestTokens: ReturnType<typeof getStoredAuthTokens>,
  expectedSessionId?: string,
): void {
  if (
    expectedSessionId !== undefined
    && (!expectedSessionId || requestTokens.sessionId !== expectedSessionId)
  ) {
    throw new RequestSessionMismatchError();
  }
}

export function initiatingSessionId(
  requestTokens: ReturnType<typeof getStoredAuthTokens>,
  options: Pick<FetchOptions, "skipAuth" | "expectedSessionId">,
): string | undefined {
  if (options.skipAuth) return undefined;
  if (options.expectedSessionId !== undefined) return options.expectedSessionId;
  return requestTokens.sessionId || undefined;
}

export function assertInitiatingSessionIsCurrent(
  expectedSessionId: string | undefined,
  backendPath: string,
): void {
  assertExpectedSession(getStoredAuthTokens(backendPath), expectedSessionId);
}

export function assertRequestCredentialScope(
  requestTokens: StoredAuthTokenSnapshot,
  backendPath: string,
  skipAuth?: boolean,
): void {
  if (skipAuth || !requestTokens.backendScope) return;
  if (!storedAuthTokenSnapshotBelongsToBackend(requestTokens, backendPath)) {
    throw new RequestSessionMismatchError();
  }
}

export function bindRetryToCurrentSession(
  options: FetchOptions,
  backendPath: string,
): FetchOptions {
  const sessionId = getStoredAuthTokens(backendPath).sessionId;
  if (!sessionId) throw new RequestSessionMismatchError();
  return { ...options, backendPath, expectedSessionId: sessionId };
}

export async function waitForTrustedSessionRecovery(
  refreshResult: AuthRefreshResult,
  requestTokens: ReturnType<typeof getStoredAuthTokens>,
  recoveryGeneration: number,
  backendPath: string,
): Promise<boolean> {
  // A terminal refresh failure can hand control to the auth store's
  // single-flight trusted-device recovery. Its explicit completion marker is
  // required so an unrelated manual login cannot replay this request.
  if (refreshResult !== "terminal-failure" || !getTrustedCredential(backendPath)) {
    return false;
  }
  return waitForTrustedSessionReplacement(
    requestTokens,
    recoveryGeneration,
    undefined,
    backendPath,
  );
}

export async function recoverFromRejectedRetriedRequest(
  requestTokens: ReturnType<typeof getStoredAuthTokens>,
  backendPath: string,
): Promise<boolean> {
  // The freshly refreshed pair was itself rejected. Clear it only when it is
  // still current, which dispatches the single trusted-device recovery. A
  // newer pair from another session must never cause this request to replay.
  const recoveryGeneration = getTrustedSessionRecoveryGeneration();
  if (!await clearAuthSessionIfRequestTokensCurrent(
    requestTokens,
    "access-token-rejected-after-refresh",
    backendPath,
  )) {
    return false;
  }
  if (!getTrustedCredential(backendPath)) return false;
  return waitForTrustedSessionReplacement(
    requestTokens,
    recoveryGeneration,
    undefined,
    backendPath,
  );
}
