import { getRuntimeConfig, loadRuntimeConfig } from "~/lib/runtime-config";
import { ApiError, makeApiErrorFromPayload, makeNetworkError } from "~/lib/api-error";
import { workshopRequestFailure } from "~/lib/workshop-request-failure";
import {
  clearAuthSessionIfRequestTokensCurrent,
  getTrustedSessionRecoveryGeneration,
  refreshAccessTokenSingleFlight,
} from "~/lib/auth-session";
import {
  getStoredAuthTokenSnapshot,
  type StoredAuthTokenSnapshot,
} from "~/lib/auth-tokens";
import { androidRequestCredentials, usesAndroidNativeSession } from "~/lib/android-native-session";
import { officialRequestOrigin } from "~/lib/official-services";
import { isTauri } from "@tauri-apps/api/core";

import { localGameReadsEnabled, LocalGameSessionChangedError, supportsLocalGameRead, TauriIpcTransport } from "./transport";

import { BACKEND_CONNECTION_ERROR_MESSAGE, parseApiResponse, readHttpResponse } from "./http-response";
import { localRoleOperation, resolveLocalRoleRequest, resolveLocalRoleUpload } from "./local-role";
import { localChatCall, resolveLocalChatRequest, resolveLocalChatUpload, resolveLocalWorkshopRequest } from "./local-chat";

import {
  attachDeviceHeader,
  assertExpectedSession,
  initiatingSessionId,
  assertInitiatingSessionIsCurrent,
  assertRequestCredentialScope,
  bindRetryToCurrentSession,
  waitForTrustedSessionRecovery,
  recoverFromRejectedRetriedRequest,
  RequestSessionMismatchError,
  type FetchOptions,
} from "./request-session";

export { RequestSessionMismatchError } from "./request-session";
export { ApiError } from "~/lib/api-error";

export type ThemeAccent = "graphite" | "ocean" | "rose" | "forest";

// 跨域共享的配置枚举（Provider 目录 / 能力路由 / 后台投递 / 推送预览）。
export type CapabilityKey =
  | "chat"
  | "vision"
  | "calendar"
  | "schedule"
  | "life"
  | "diary"
  | "contact"
  | "workshop"
  | "memory"
  | "deep_recall"
  | "intent"
  | "image"
  | "web_search"
  | "rerank"
  | "embedding";
export type ModelRoleKey = "common" | "embedding" | "rerank" | "image";
export type ProviderCatalogSource = "system" | "user";
export type PushPreviewLevel = "off" | "role_only" | "generic_message" | "full_preview";

const BACKEND_CONFIGURATION_ERROR_MESSAGE = "未配置远端服务地址，请联系管理员";



export type SessionBoundRequestOptions = {
  expectedSessionId: string;
  signal?: AbortSignal;
};

async function getResolvedRuntimeConfig() {
  await loadRuntimeConfig();
  return getRuntimeConfig();
}

async function resolveRequestBackendPath(explicitBackendPath?: string): Promise<string> {
  // Keep an already-resolved/explicit backend stable for this operation. On a
  // cold packaged start there may be no usable path yet, so wait for the
  // deployment config and resolve it exactly once.
  const backendPathAtStart = explicitBackendPath || getRuntimeConfig().backendPath;
  if (backendPathAtStart) return requireBackendPath(backendPathAtStart);
  const runtime = await getResolvedRuntimeConfig();
  return requireBackendPath(runtime.backendPath);
}

function requireBackendPath(backendPath: string): string {
  if (!backendPath) {
    throw makeNetworkError(BACKEND_CONFIGURATION_ERROR_MESSAGE);
  }
  return backendPath;
}

async function bindRequest(options: FetchOptions, workshop = false) {
  // Read credentials before resolving the backend. A replacement login cannot inherit
  // a request that started while the original account was active.
  options.signal?.throwIfAborted();
  const tokens = getStoredAuthTokenSnapshot();
  const sessionId = workshop
    ? (options.expectedSessionId ?? tokens.sessionId) || undefined
    : initiatingSessionId(tokens, options);
  assertExpectedSession(tokens, sessionId);
  const retryOptions = sessionId === undefined ? options : { ...options, expectedSessionId: sessionId };
  const backendPath = await resolveRequestBackendPath(options.backendPath);
  options.signal?.throwIfAborted();
  assertRequestCredentialScope(tokens, backendPath, options.skipAuth);
  assertInitiatingSessionIsCurrent(sessionId, backendPath);
  return { tokens, sessionId, backendPath, retryOptions };
}

async function readRequest(
  path: string,
  scope: Awaited<ReturnType<typeof bindRequest>>,
  options: FetchOptions,
  method: string,
  mode: Parameters<typeof readHttpResponse>[0]["mode"],
  formData?: FormData,
  accountExport = false,
) {
  const { backendPath, sessionId } = scope;
  const authenticated = !options.skipAuth;
  const tokens = authenticated && usesAndroidNativeSession()
    ? await androidRequestCredentials(scope.tokens)
    : scope.tokens;
  const retryOptions = { ...scope.retryOptions, backendPath };
  const origin = await officialRequestOrigin(backendPath, `/api${path}`);
  const headers: Record<string, string> = {};
  if (mode === "workshop" || (mode === "json" && options.body !== undefined)) {
    headers["Content-Type"] = "application/json";
  }
  const browserSession = mode === "json" && options.browserSession;
  if (browserSession) headers["X-T2-Browser-Session"] = "1";
  if (mode === "json" && options.reauthToken) headers["X-T2-Reauth-Token"] = options.reauthToken;
  if (authenticated && tokens.accessToken) {
    headers.Authorization = `Bearer ${tokens.accessToken}`;
    attachDeviceHeader(headers);
  }
  const result = await readHttpResponse({
    path,
    url: `${origin}/api${path}`,
    mode,
    refreshClock: authenticated && Boolean(tokens.accessToken),
    verifySession: () => assertInitiatingSessionIsCurrent(sessionId, backendPath),
    retryRead: mode !== "upload" && method === "GET" && authenticated,
    init: {
      method,
      headers,
      credentials: browserSession ? "include" : undefined,
      redirect: isTauri() || browserSession || accountExport ? "error" : undefined,
      cache: "no-store",
      signal: options.signal,
      body: mode === "upload" ? formData
        : options.body === undefined ? undefined : JSON.stringify(options.body),
    },
  });
  return { ...result, tokens, retryOptions };
}

export async function request<T>(
  path: string,
  options: FetchOptions = {},
  allowAuthRetry = true,
  allowTrustedRecoveryReplay = true,
): Promise<T> {
  const scope = await bindRequest(options);
  const { backendPath, sessionId: requestSessionId } = scope;
  const method = options.method || "GET";
  if (!options.skipAuth && localGameReadsEnabled()) {
    const localChat = resolveLocalChatRequest(method, path, options.body);
    if (localChat) return localChatCall<T>(localChat, backendPath, requestSessionId || "", options.signal);
  }
  const useLocalRead = !options.skipAuth && (localGameReadsEnabled()) && supportsLocalGameRead(method, path);
  if (useLocalRead) {
    const transport = new TauriIpcTransport(backendPath, requestSessionId || "");
    try {
      const response = await transport.request(`${backendPath}/api${path}`, {
        method,
        signal: options.signal,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
      const payload = parseApiResponse(await response.json());
      if (!payload) throw makeNetworkError("暂时无法读取本机资料");
      options.signal?.throwIfAborted();
      assertInitiatingSessionIsCurrent(requestSessionId, backendPath);
      if (payload.code !== 200) throw makeApiErrorFromPayload(payload, payload.code);
      return payload.data as T;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof LocalGameSessionChangedError || error instanceof RequestSessionMismatchError) {
        throw new RequestSessionMismatchError();
      }
      if (error instanceof ApiError) throw error;
      throw makeNetworkError("暂时无法读取本机资料");
    }
  }
  if (!options.skipAuth && (localGameReadsEnabled())) {
    const localRole = resolveLocalRoleRequest(method, path, options.body);
    if (localRole) {
      return localRoleOperation<T>(localRole.operation, localRole.body, backendPath, requestSessionId || "", options.signal);
    }
  }
  const isPackageRequest = requestSessionId !== undefined && (
    (method === "GET" && path === "/my/package-offers")
    || (method === "POST" && (path === "/my/package-redemptions/preview" || path === "/my/package-redemptions"))
  );
  const exportBody = options.body as { op?: unknown; confirmation_token?: unknown; verification_code?: unknown } | undefined;
  const isAccountExportRequest = !options.skipAuth && Boolean(requestSessionId) && (
    (method === "GET" && path === "/account/data")
    || (method === "POST" && path === "/account/data/preview" && exportBody?.op === "export_data")
    || (method === "POST" && /^\/account\/data\/tasks\/[1-9]\d*\/confirm$/.test(path)
      && typeof exportBody?.confirmation_token === "string" && exportBody.verification_code === undefined)
    || (method === "POST" && options.nativeAccountExportRetry && /^\/account\/data\/tasks\/[1-9]\d*\/retry$/.test(path))
  );
  if ((localGameReadsEnabled()) && !path.startsWith("/auth/") && !path.startsWith("/game/v1/")
    && !(method === "GET" && path === "/access/me")
    && !(method === "GET" && path === "/public/workshop-tips")
    && !(method === "GET" && path === "/features/availability" && !options.skipAuth && requestSessionId)
    && !(path === "/notifications/privacy" && (method === "GET" || method === "PATCH"))
    && !(usesAndroidNativeSession() && ((path.startsWith("/push/installations/")
      && (method === "PUT" || method === "DELETE")) || (path === "/push/receipts" && method === "POST")))
    && !isPackageRequest && !isAccountExportRequest) {
    throw makeNetworkError("当前本机模式暂不支持此操作");
  }
  const { response, payload, tokens, retryOptions } = await readRequest(
    path, scope, options, method, "json",
    undefined,
    isAccountExportRequest,
  );
  if (response.ok && payload.code === 200) return payload.data as T;
  const status = response.ok ? payload.code : response.status;
  if (status === 403 && path !== "/access/me" && typeof window !== "undefined") window.dispatchEvent(new Event("t2:access-denied"));
  return retryAfterAuthentication({
    error: makeApiErrorFromPayload(payload, status), tokens, options: retryOptions,
    backendPath, allowAuthRetry, allowTrustedRecoveryReplay,
    retry: (options, allowRefresh, allowRecovery) => request<T>(path, options, allowRefresh, allowRecovery),
  });
}

/**
 * Raw fetch for the workshop v2 endpoints. The ReturnResult shape
 * `{code, msg, data, trace_id}` still wraps the workshop envelope, so outer
 * transport/auth failures are normalized to `ApiError` before callers inspect
 * the inner `{status, error_code, ...}` payload.
 *
 * Caller is responsible for interpreting the envelope.
 */
export async function rawWorkshopFetch<T>(
  path: string,
  init: { method?: string; body?: unknown },
  allowAuthRetry = true,
  allowTrustedRecoveryReplay = true,
  expectedSessionId?: string,
  initiatingBackendPath?: string,
): Promise<T> {
  const scope = await bindRequest({
    expectedSessionId,
    backendPath: initiatingBackendPath,
  }, true);
  const { backendPath, sessionId: requestSessionId } = scope;
  const method = init.method || "POST";
  if (localGameReadsEnabled()) {
    const localRequest = resolveLocalWorkshopRequest(method, path, init.body);
    if (localRequest) return localChatCall<T>(localRequest, backendPath, requestSessionId || "");
    throw makeNetworkError("当前本机模式暂不支持此操作");
  }
  const { response, payload, tokens } = await readRequest(
    path, scope, { body: init.body }, method, "workshop",
  );
  if (response.ok && payload.code === 200) return payload as T;
  return retryAfterAuthentication({
    error: makeApiErrorFromPayload(payload, response.ok ? payload.code : response.status),
    tokens, options: { backendPath, expectedSessionId: requestSessionId },
    backendPath, allowAuthRetry, allowTrustedRecoveryReplay,
    transientFailure: () => workshopRequestFailure(path, "authentication"),
    retry: (options, allowRefresh, allowRecovery) => rawWorkshopFetch<T>(path, init, allowRefresh, allowRecovery, options.expectedSessionId, backendPath),
  });
}

export async function requestForm<T>(
  path: string,
  formData: FormData,
  options: Omit<FetchOptions, "body"> & { replayAfterAuthRefresh?: boolean } = {},
  allowAuthRetry = true,
  allowTrustedRecoveryReplay = true,
): Promise<T> {
  const scope = await bindRequest(options);
  const { backendPath, sessionId: requestSessionId } = scope;
  const method = options.method || "POST";
  if ((localGameReadsEnabled())) {
    if (!options.skipAuth && (options.method ?? "POST") === "POST") {
      const localChat = await resolveLocalChatUpload(path, formData);
      if (localChat) return localChatCall<T>(localChat, backendPath, requestSessionId || "", options.signal);
    }
    const localRole = !options.skipAuth && (options.method ?? "POST") === "POST"
      ? await resolveLocalRoleUpload(path, formData) : null;
    if (localRole) {
      return localRoleOperation<T>(localRole.operation, localRole.body, backendPath, requestSessionId || "", options.signal);
    }
    throw makeNetworkError("当前本机模式暂不支持此操作");
  }
  const { response, payload, tokens, retryOptions } = await readRequest(path, scope, options, method, "upload", formData);
  if (response.ok && payload.code === 200) return payload.data as T;
  return retryAfterAuthentication({
    error: makeApiErrorFromPayload(payload, response.ok ? payload.code : response.status), tokens,
    options: retryOptions, backendPath, allowAuthRetry, allowTrustedRecoveryReplay,
    allowReplay: options.replayAfterAuthRefresh !== false,
    retry: (options, allowRefresh, allowRecovery) => requestForm<T>(path, formData, options, allowRefresh, allowRecovery),
  });
}

async function retryAfterAuthentication<T>(context: {
  error: ApiError;
  tokens: StoredAuthTokenSnapshot;
  options: FetchOptions;
  backendPath: string;
  allowAuthRetry: boolean;
  allowTrustedRecoveryReplay: boolean;
  allowReplay?: boolean;
  transientFailure?: () => Error;
  retry: (options: FetchOptions, allowRefresh: boolean, allowRecovery: boolean) => Promise<T>;
}): Promise<T> {
  const { error, tokens, options, backendPath, allowAuthRetry, allowTrustedRecoveryReplay, allowReplay = true, retry } = context;
  if (options.skipAuth || !shouldRefreshAuth(error)) throw error;
  options.signal?.throwIfAborted();
  if (allowAuthRetry) {
    assertInitiatingSessionIsCurrent(options.expectedSessionId, backendPath);
    const recoveryGeneration = getTrustedSessionRecoveryGeneration();
    const refreshed = await refreshAccessTokenSingleFlight(backendPath);
    options.signal?.throwIfAborted();
    if (refreshed === "refreshed" && allowReplay) return retry(options, false, true);
    if (refreshed === "transient-failure") throw context.transientFailure?.() ?? makeNetworkError(BACKEND_CONNECTION_ERROR_MESSAGE);
    if (await waitForTrustedSessionRecovery(refreshed, tokens, recoveryGeneration, backendPath) && allowReplay) {
      return retry(bindRetryToCurrentSession(options, backendPath), false, false);
    }
  } else if (allowTrustedRecoveryReplay) {
    if (await recoverFromRejectedRetriedRequest(tokens, backendPath) && allowReplay) {
      return retry(bindRetryToCurrentSession(options, backendPath), false, false);
    }
  } else {
    await clearAuthSessionIfRequestTokensCurrent(tokens, "access-token-rejected-after-trusted-recovery", backendPath);
  }
  options.signal?.throwIfAborted();
  throw error;
}

export function shouldRefreshAuth(error: ApiError): boolean {
  return error.httpStatus === 401 || error.errorCode === "AUTH-1002" || error.errorCode === "AUTH-1003";
}
