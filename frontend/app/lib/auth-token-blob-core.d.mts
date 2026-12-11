export type AuthTokenBlob = {
  version: 2;
  tokenVersion: number;
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  backendScope: string;
};

export declare const AUTH_TOKEN_BLOB_VERSION: 2;

export declare function parseAuthTokenBlob(
  raw: string | null,
  normalizeBackendScope: (value: string | null | undefined) => string,
): AuthTokenBlob | null;

export declare function parseBackendScopedAuthTokenBlob(
  raw: string | null,
  backendPath: string | null | undefined,
  normalizeBackendScope: (value: string | null | undefined) => string,
): AuthTokenBlob | null;
