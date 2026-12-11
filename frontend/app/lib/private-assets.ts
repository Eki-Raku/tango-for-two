import { useEffect, useState } from "react";

import { AUTH_SESSION_CHANGED_EVENT, getStoredAuthTokens } from "~/lib/auth-tokens";
import {
  clearAuthSessionIfRequestTokensCurrent,
  refreshAccessTokenSingleFlight,
} from "~/lib/auth-session";
import { resolveAssetUrl } from "~/lib/runtime-config";
import { normalizeBackendPath } from "~/lib/runtime-config-core";

import { localRoleOperation } from "~/lib/api/local-role";
import { localGameReadsEnabled } from "~/lib/api/transport";

const LOCAL_MEDIA_REFERENCE = /^(?:t2-local-media:[0-9a-f]{64}|t2-shared-reference:[1-9]\d*:[0-9a-f]{64}|t2-shared-original:[1-9]\d*:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

type ScopedAssetEntry = {
  url: string;
  revocable: boolean;
};
type ScopedAssetInflight = {
  controller: AbortController;
  promise: Promise<string>;
  waiters: Set<symbol>;
};

const scopedAssetCache = new Map<string, ScopedAssetEntry>();
const scopedAssetInflight = new Map<string, ScopedAssetInflight>();
const scopeGenerations = new Map<string, number>();
let allScopesGeneration = 0;
const PRIVATE_ASSET_CACHE_PREFIX = "t2-private-assets-v2-";
const PRIVATE_ASSET_CACHE_MAX_ENTRIES = 192;
const PRIVATE_ASSET_MEMORY_MAX_ENTRIES = 192;

type AssetCacheLike = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  keys(): Promise<readonly Request[]>;
  delete(request: Request): Promise<boolean>;
};

type AssetCacheStorageLike = {
  open(name: string): Promise<AssetCacheLike>;
  keys(): Promise<readonly string[]>;
  delete(name: string): Promise<boolean>;
};

function persistentCacheStorage(): AssetCacheStorageLike | null {
  // Browser Cache Storage persists in the browser profile; Tauri maps the
  // same API to the isolated WebView profile under the application's cache data.
  const storage = (globalThis as typeof globalThis & { caches?: CacheStorage }).caches;
  return storage ?? null;
}

function stableHash(value: string): string {
  return [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]
    .map((seed, seedIndex) => {
      let hash = seed;
      for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index) + seedIndex;
        hash = Math.imul(hash, 0x01000193 + seedIndex * 2);
      }
      return (hash >>> 0).toString(36);
    })
    .join("-");
}

function cacheNameForScope(scopeKey: string): string {
  return `${PRIVATE_ASSET_CACHE_PREFIX}${stableHash(scopeKey)}`;
}

async function openAssetCache(
  scopeKey: string,
  storage: AssetCacheStorageLike | null = persistentCacheStorage(),
): Promise<AssetCacheLike | null> {
  if (!storage || !scopeKey) return null;
  try {
    return await storage.open(cacheNameForScope(scopeKey));
  } catch {
    return null;
  }
}

function requestForAsset(backendPath: string, reference: string): Request {
  const href = resolveAssetUrl(reference, normalizeBackendPath(backendPath));
  return new Request(href, { method: "GET" });
}

function responseFromBlob(blob: Blob): Response {
  const headers = new Headers();
  if (blob.type) headers.set("Content-Type", blob.type);
  headers.set("X-Private-Asset", "cached");
  return new Response(blob, {
    status: 200,
    statusText: "OK",
    headers,
  });
}

function getScopeKey(backendPath: string, sessionKey: string): string {
  return `${normalizeBackendPath(backendPath)}\u0000${String(sessionKey || "").trim()}`;
}

export async function readPersistentPrivateAssetBlob(
  reference: string,
  backendPath: string,
  sessionKey: string,
  storage: AssetCacheStorageLike | null = persistentCacheStorage(),
  signal?: AbortSignal,
): Promise<Blob | null> {
  if (signal?.aborted || LOCAL_MEDIA_REFERENCE.test(reference) || !isPrivateAssetReference(reference)) return null;
  const scopeKey = getScopeKey(backendPath, sessionKey);
  const cache = await openAssetCache(scopeKey, storage);
  if (!cache || signal?.aborted) return null;
  try {
    const cached = await cache.match(requestForAsset(backendPath, reference));
    if (!cached?.ok || signal?.aborted) return null;
    const contentType = String(cached.headers.get("Content-Type") || "").toLowerCase();
    if (!contentType.startsWith("image/")) return null;
    return await cached.blob();
  } catch {
    return null;
  }
}

export async function writePersistentPrivateAssetBlob(
  reference: string,
  backendPath: string,
  sessionKey: string,
  blob: Blob,
  storage: AssetCacheStorageLike | null = persistentCacheStorage(),
): Promise<void> {
  if (!storage || LOCAL_MEDIA_REFERENCE.test(reference) || !isPrivateAssetReference(reference) || !blob.type.startsWith("image/")) return;
  const scopeKey = getScopeKey(backendPath, sessionKey);
  const cache = await openAssetCache(scopeKey, storage);
  if (!cache) return;
  try {
    const request = requestForAsset(backendPath, reference);
    await cache.put(request, responseFromBlob(blob));
    const keys = await cache.keys();
    const overflow = keys.length - PRIVATE_ASSET_CACHE_MAX_ENTRIES;
    if (overflow > 0) {
      await Promise.all(keys.slice(0, overflow).map((key) => cache.delete(key)));
    }
  } catch {
    // Persistent cache is an optimization; quota and WebView support must not block rendering.
  }
}

async function clearPersistentPrivateAssetScope(
  scopeKey: string,
  storage: AssetCacheStorageLike | null = persistentCacheStorage(),
): Promise<void> {
  if (!storage || !scopeKey) return;
  try {
    await storage.delete(cacheNameForScope(scopeKey));
  } catch {
    // Scope cleanup is best-effort because some WebViews can already be shutting down.
  }
}

export async function clearPersistentPrivateAssetScopes(
  storage: AssetCacheStorageLike | null = persistentCacheStorage(),
): Promise<void> {
  if (!storage) return;
  try {
    const keys = await storage.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith(PRIVATE_ASSET_CACHE_PREFIX))
        .map((key) => storage.delete(key)),
    );
  } catch {
    // Scope cleanup is best-effort because some WebViews can already be shutting down.
  }
}

function getAssetCacheKey(scopeKey: string, reference: string): string {
  return `${scopeKey}\u0000${reference}`;
}

function publishScopedAssetCache(
  cacheKey: string,
  entry: ScopedAssetEntry,
): void {
  const replaced = scopedAssetCache.get(cacheKey);
  if (replaced?.revocable && replaced.url !== entry.url) {
    URL.revokeObjectURL(replaced.url);
  }
  scopedAssetCache.delete(cacheKey);
  scopedAssetCache.set(cacheKey, entry);
  while (scopedAssetCache.size > PRIVATE_ASSET_MEMORY_MAX_ENTRIES) {
    const oldestKey = scopedAssetCache.keys().next().value as string | undefined;
    if (!oldestKey) return;
    const oldest = scopedAssetCache.get(oldestKey);
    if (oldest?.revocable) URL.revokeObjectURL(oldest.url);
    scopedAssetCache.delete(oldestKey);
  }
}

function getScopeGeneration(scopeKey: string): number {
  return scopeGenerations.get(scopeKey) || 0;
}

function abortError(): DOMException {
  return new DOMException("asset request aborted", "AbortError");
}

function assertScopeActive(
  signal: AbortSignal | undefined,
  scopeKey: string,
  scopeGeneration: number,
  globalGeneration: number,
): void {
  if (
    signal?.aborted
    || getScopeGeneration(scopeKey) !== scopeGeneration
    || allScopesGeneration !== globalGeneration
  ) {
    throw abortError();
  }
}

function waitForScopedAsset(
  entry: ScopedAssetInflight,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) return Promise.reject(abortError());
  const waiter = Symbol("scoped-asset-waiter");
  entry.waiters.add(waiter);
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      entry.waiters.delete(waiter);
    };
    const onAbort = () => {
      cleanup();
      if (entry.waiters.size === 0) entry.controller.abort();
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export function isPrivateAssetReference(value: string | null | undefined): boolean {
  const reference = String(value || "").trim();
  return LOCAL_MEDIA_REFERENCE.test(reference) || /^\/api\/assets\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(reference);
}

export async function fetchAssetBlob(
  reference: string,
  backendPath: string,
  fetchImpl: typeof fetch = fetch,
  allowAuthRetry = true,
  signal?: AbortSignal,
): Promise<Blob> {
  const normalizedReference = reference.trim();
  if (LOCAL_MEDIA_REFERENCE.test(normalizedReference)) {
    if (!localGameReadsEnabled()) {
      throw new Error("local media unavailable");
    }
    const { sessionId } = getStoredAuthTokens(backendPath);
    const asset = await localRoleOperation<{ content: string; mime_type: string }>(
      "read_media", { key: normalizedReference }, backendPath, sessionId, signal,
    );
    const bytes = Uint8Array.from(atob(asset.content), character => character.charCodeAt(0));
    return new Blob([bytes], { type: asset.mime_type });
  }
  const url = resolveAssetUrl(reference, backendPath);
  if (!url) throw new Error("asset URL is empty");
  const headers: Record<string, string> = {};
  const requestTokens = getStoredAuthTokens(backendPath);
  if (isPrivateAssetReference(reference)) {
    const accessToken = requestTokens.accessToken;
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  }

  const response = await fetchImpl(url, {
    method: "GET",
    headers,
    cache: "no-store",
    signal,
  });
  if (response.status === 401 && isPrivateAssetReference(reference)) {
    if (allowAuthRetry) {
      const refresh = await refreshAccessTokenSingleFlight(backendPath);
      if (refresh === "refreshed") {
        return fetchAssetBlob(reference, backendPath, fetchImpl, false, signal);
      }
      if (refresh === "transient-failure") {
        throw new Error("asset authentication refresh failed transiently");
      }
    } else {
      await clearAuthSessionIfRequestTokensCurrent(
        requestTokens,
        "asset-access-token-rejected-after-refresh",
        backendPath,
      );
    }
  }

  if (!response.ok) throw new Error(`asset request failed (${response.status})`);
  const contentType = String(response.headers.get("Content-Type") || "").toLowerCase();
  if (!contentType.startsWith("image/")) {
    throw new Error("asset response is not an image");
  }
  return response.blob();
}

export async function resolveScopedAssetUrl(
  reference: string | null | undefined,
  backendPath: string,
  sessionKey: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string> {
  const normalizedReference = String(reference || "").trim();
  if (!normalizedReference) return "";

  const normalizedBackendPath = normalizeBackendPath(backendPath);
  const normalizedSessionKey = String(sessionKey || "").trim();
  if (!normalizedBackendPath || !normalizedSessionKey) {
    return "";
  }

  const scopeKey = getScopeKey(normalizedBackendPath, normalizedSessionKey);
  const cacheKey = getAssetCacheKey(scopeKey, normalizedReference);
  if (signal?.aborted) throw abortError();
  const cached = scopedAssetCache.get(cacheKey);
  if (cached) return cached.url;

  const scopeGeneration = getScopeGeneration(scopeKey);
  const globalGeneration = allScopesGeneration;
  assertScopeActive(signal, scopeKey, scopeGeneration, globalGeneration);

  if (!isPrivateAssetReference(normalizedReference)) {
    const resolved = resolveAssetUrl(normalizedReference, normalizedBackendPath);
    if (resolved) {
      publishScopedAssetCache(cacheKey, { url: resolved, revocable: false });
    }
    return resolved;
  }

  let inflight = scopedAssetInflight.get(cacheKey);
  // React StrictMode may immediately remount after the last waiter cancels.
  // Never attach the new subscriber to an already-aborted request.
  if (inflight?.controller.signal.aborted) inflight = undefined;
  if (!inflight) {
    const controller = new AbortController();
    inflight = {
      controller,
      waiters: new Set<symbol>(),
      promise: Promise.resolve(""),
    };
    const createdEntry = inflight;
    inflight.promise = (async () => {
      let blob = await readPersistentPrivateAssetBlob(
        normalizedReference,
        normalizedBackendPath,
        normalizedSessionKey,
        undefined,
        controller.signal,
      );
      if (!blob) {
        assertScopeActive(controller.signal, scopeKey, scopeGeneration, globalGeneration);
        blob = await fetchAssetBlob(
          normalizedReference,
          normalizedBackendPath,
          fetchImpl,
          true,
          controller.signal,
        );
        assertScopeActive(
          controller.signal,
          scopeKey,
          scopeGeneration,
          globalGeneration,
        );
        await writePersistentPrivateAssetBlob(
          normalizedReference,
          normalizedBackendPath,
          normalizedSessionKey,
          blob,
        );
      }
      assertScopeActive(
        controller.signal,
        scopeKey,
        scopeGeneration,
        globalGeneration,
      );
      const objectUrl = URL.createObjectURL(blob);
      try {
        assertScopeActive(
          controller.signal,
          scopeKey,
          scopeGeneration,
          globalGeneration,
        );
      } catch (error) {
        URL.revokeObjectURL(objectUrl);
        throw error;
      }
      publishScopedAssetCache(cacheKey, { url: objectUrl, revocable: true });
      return objectUrl;
    })().finally(() => {
      if (scopedAssetInflight.get(cacheKey) === createdEntry) {
        scopedAssetInflight.delete(cacheKey);
      }
    });
    scopedAssetInflight.set(cacheKey, inflight);
  }
  return waitForScopedAsset(inflight, signal);
}

export function clearPrivateAssetScope(backendPath: string, sessionKey: string): void {
  const scopeKey = getScopeKey(backendPath, sessionKey);
  if (!scopeKey) return;
  scopeGenerations.set(scopeKey, getScopeGeneration(scopeKey) + 1);
  const prefix = `${scopeKey}\u0000`;
  for (const [cacheKey, entry] of scopedAssetInflight.entries()) {
    if (!cacheKey.startsWith(prefix)) continue;
    entry.controller.abort();
    scopedAssetInflight.delete(cacheKey);
  }
  for (const [cacheKey, entry] of scopedAssetCache.entries()) {
    if (!cacheKey.startsWith(prefix)) continue;
    if (entry.revocable) URL.revokeObjectURL(entry.url);
    scopedAssetCache.delete(cacheKey);
  }
  void clearPersistentPrivateAssetScope(scopeKey);
}

export function clearAllPrivateAssetScopes(): void {
  allScopesGeneration += 1;
  for (const entry of scopedAssetInflight.values()) {
    entry.controller.abort();
  }
  scopedAssetInflight.clear();
  for (const entry of scopedAssetCache.values()) {
    if (entry.revocable) URL.revokeObjectURL(entry.url);
  }
  scopedAssetCache.clear();
  scopeGenerations.clear();
  void clearPersistentPrivateAssetScopes();
}

export function useAuthenticatedAssetUrl(
  reference: string | null | undefined,
  backendPath: string,
  sessionKey = "",
): string {
  const [resolved, setResolved] = useState("");
  const [authGeneration, setAuthGeneration] = useState(0);

  useEffect(() => {
    const invalidate = () => setAuthGeneration((current) => current + 1);
    window.addEventListener(AUTH_SESSION_CHANGED_EVENT, invalidate);
    return () => {
      window.removeEventListener(AUTH_SESSION_CHANGED_EVENT, invalidate);
    };
  }, []);

  useEffect(() => {
    const normalized = String(reference || "").trim();
    if (!normalized) {
      setResolved("");
      return;
    }

    setResolved("");
    if (!isPrivateAssetReference(normalized)) {
      setResolved(resolveAssetUrl(normalized, backendPath));
      return;
    }

    const normalizedSessionKey = String(
      sessionKey || getStoredAuthTokens(backendPath).sessionId || "",
    ).trim();
    let cancelled = false;
    const controller = new AbortController();

    if (!normalizedSessionKey) {
      let objectUrl = "";
      void fetchAssetBlob(normalized, backendPath, fetch, true, controller.signal)
        .then((blob) => {
          if (cancelled) return;
          objectUrl = URL.createObjectURL(blob);
          setResolved(objectUrl);
        })
        .catch(() => {
          if (!cancelled) setResolved("");
        });
      return () => {
        cancelled = true;
        controller.abort();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }

    void resolveScopedAssetUrl(
      normalized,
      backendPath,
      normalizedSessionKey,
      fetch,
      controller.signal,
    )
      .then((url) => {
        if (cancelled) return;
        setResolved(url);
      })
      .catch(() => {
        if (!cancelled) setResolved("");
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [backendPath, reference, sessionKey, authGeneration]);

  return resolved;
}
