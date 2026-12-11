export const AUTH_TOKEN_BLOB_VERSION = 2;

/**
 * Parse the atomic auth blob without touching browser storage. The caller owns
 * backend normalization so this stays usable by both the SPA and Node-based
 * real-browser fixtures.
 *
 * @param {string | null} raw
 * @param {(value: string | null | undefined) => string} normalizeBackendScope
 * @returns {{
 *   version: 2;
 *   tokenVersion: number;
 *   accessToken: string;
 *   refreshToken: string;
 *   sessionId: string;
 *   backendScope: string;
 * } | null}
 */
export function parseAuthTokenBlob(raw, normalizeBackendScope) {
  if (!raw || typeof normalizeBackendScope !== "function") return null;
  try {
    const value = JSON.parse(raw);
    const backendScope = normalizeBackendScope(
      typeof value?.backendScope === "string" ? value.backendScope : "",
    );
    if (
      value?.version !== AUTH_TOKEN_BLOB_VERSION
      || !Number.isInteger(value?.tokenVersion)
      || Number(value.tokenVersion) < 1
      || !backendScope
    ) {
      return null;
    }
    return {
      version: AUTH_TOKEN_BLOB_VERSION,
      tokenVersion: Number(value.tokenVersion),
      accessToken: String(value.accessToken || ""),
      refreshToken: String(value.refreshToken || ""),
      sessionId: String(value.sessionId || ""),
      backendScope,
    };
  } catch {
    return null;
  }
}

/**
 * Parse only credentials owned by the requested normalized backend base path.
 *
 * @param {string | null} raw
 * @param {string | null | undefined} backendPath
 * @param {(value: string | null | undefined) => string} normalizeBackendScope
 */
export function parseBackendScopedAuthTokenBlob(
  raw,
  backendPath,
  normalizeBackendScope,
) {
  const expectedBackendScope = normalizeBackendScope(backendPath);
  if (!expectedBackendScope) return null;
  const blob = parseAuthTokenBlob(raw, normalizeBackendScope);
  return blob?.backendScope === expectedBackendScope ? blob : null;
}
