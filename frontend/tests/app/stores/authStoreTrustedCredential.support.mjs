import assert from "node:assert/strict";

import test from "node:test";

class MemoryStorage {
  #values = new Map();

  onGet = null;

  clear() {
    this.#values.clear();
  }

  getItem(key) {
    const value = this.#values.get(key) ?? null;
    this.onGet?.(key);
    return value;
  }

  setItem(key, value) {
    this.#values.set(key, String(value));
  }

  removeItem(key) {
    this.#values.delete(key);
  }
}

globalThis.window = new EventTarget();

Object.defineProperty(globalThis.window, "location", {
  configurable: true,
  value: { protocol: "https:", hostname: "localhost" },
});

globalThis.localStorage = new MemoryStorage();

globalThis.document = { cookie: "", documentElement: { dataset: {} } };

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    language: "zh-CN",
    languages: ["zh-CN"],
    platform: "macOS",
    userAgent: "Auth store test",
  },
});

const nativeFetch = globalThis.fetch;

const bootstrapFetch = async (url, init) => {
  if (String(url).endsWith("/t2-config.json")) {
    return new Response(JSON.stringify({ backendPath: "https://packaged-api.game.example" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return nativeFetch(url, init);
};

globalThis.fetch = bootstrapFetch;

const {
  clearAuthSession,
  refreshAccessTokenSingleFlight,
} = await import("../../../app/lib/auth-session.ts");

const { authApi, roleApi } = await import("../../../app/lib/api.ts");

const { ApiError } = await import("../../../app/lib/api-error.ts");

const {
  getTrustedCredential,
  setTrustedCredential,
} = await import("../../../app/lib/device-identity.ts");

const {
  getStoredAuthTokens,
  setStoredAuthTokens,
} = await import("../../../app/lib/auth-tokens.ts");

const { applyExternalAuthStorageChange, useAuthStore } = await import("../../../app/stores/authStore.ts");

const originalLogout = authApi.logout;

const originalLogin = authApi.login;

const originalSilentLogin = authApi.silentLogin;

const originalProfile = authApi.profile;

const originalFetch = globalThis.fetch;

export { assert, test, MemoryStorage, nativeFetch, bootstrapFetch, clearAuthSession, refreshAccessTokenSingleFlight, authApi, roleApi, ApiError, getTrustedCredential, setTrustedCredential, getStoredAuthTokens, setStoredAuthTokens, applyExternalAuthStorageChange, useAuthStore, originalLogout, originalLogin, originalSilentLogin, originalProfile, originalFetch };
