import { normalizeBackendPath } from "./runtime-config-core";

type RoleImageCacheScope = {
  backendPath: string;
  accountId: string;
  roleId: number;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type IndexedStorageLike = StorageLike & Pick<Storage, "length" | "key">;

const STATIC_RESOURCE_CACHE_PREFIX = "t2:static-resource:v1";

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function backendOrigin(backendPath: string): string {
  try {
    return new URL(backendPath, "http://localhost").origin;
  } catch {
    return "";
  }
}

function browserStorage(): IndexedStorageLike | null {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return null;
  return window.localStorage;
}

export function clearCachedStaticResourceMetadata(
  scope: Pick<RoleImageCacheScope, "backendPath" | "accountId">,
  storage: IndexedStorageLike | null = browserStorage(),
): void {
  if (!storage || !scope.accountId) return;
  const scopedPrefix = [
    STATIC_RESOURCE_CACHE_PREFIX,
    stableHash(normalizeBackendPath(scope.backendPath)),
    stableHash(scope.accountId.trim()),
    "",
  ].join(":");
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(scopedPrefix)) keys.push(key);
  }
  keys.forEach((key) => storage.removeItem(key));
}

export function buildRoleImageCacheKey(scope: RoleImageCacheScope): string {
  return [
    STATIC_RESOURCE_CACHE_PREFIX,
    stableHash(normalizeBackendPath(scope.backendPath)),
    stableHash(scope.accountId.trim()),
    "role",
    String(scope.roleId),
  ].join(":");
}

export function sanitizeCacheableUploadUrl(value: string | null | undefined, backendPath: string): string {
  const raw = String(value || "").trim();
  const origin = backendOrigin(backendPath);
  if (!raw || !origin) return "";
  try {
    const url = new URL(raw, origin);
    if (url.origin !== origin || !url.pathname.startsWith("/uploads/")) return "";
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

export function readCachedRoleImageUrl(
  scope: RoleImageCacheScope,
  storage: StorageLike | null = browserStorage(),
): string {
  if (!storage || !scope.accountId || scope.roleId <= 0) return "";
  const key = buildRoleImageCacheKey(scope);
  try {
    const cached = JSON.parse(storage.getItem(key) || "null") as { url?: unknown } | null;
    const url = sanitizeCacheableUploadUrl(typeof cached?.url === "string" ? cached.url : "", scope.backendPath);
    if (!url) storage.removeItem(key);
    return url;
  } catch {
    storage.removeItem(key);
    return "";
  }
}

export function writeCachedRoleImageUrl(
  scope: RoleImageCacheScope,
  value: string | null | undefined,
  storage: StorageLike | null = browserStorage(),
): void {
  if (!storage || !scope.accountId || scope.roleId <= 0) return;
  const key = buildRoleImageCacheKey(scope);
  const url = sanitizeCacheableUploadUrl(value, scope.backendPath);
  if (!url) {
    storage.removeItem(key);
    return;
  }
  storage.setItem(key, JSON.stringify({ url }));
}
