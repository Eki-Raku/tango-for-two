import {
  AUTH_SESSION_EXPIRED_EVENT,
} from "~/lib/auth-session";
import { withAuthSessionMutationLock } from "~/lib/auth-session-mutation";
import {
  AUTH_TOKEN_BLOB_STORAGE_KEY,
  AUTH_TOKEN_CHANGED_EVENT,
  getStoredAuthTokens,
  hasSessionRefresh,
  parseStoredAuthTokens,
} from "~/lib/auth-tokens";
import { TRUSTED_CREDENTIAL_STORAGE_KEY, getTrustedCredential } from "~/lib/device-identity";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { anonymousAuthState, unverifiedAuthSession } from "./authStoreDomain";
import type { AuthState } from "./authStore";

type AuthStorePort = {
  getState: () => AuthState;
  setState: (patch: Partial<AuthState>) => void;
};

type AuthStoreEventOptions = {
  cancelTrustedRecovery: () => void;
  getActiveSilentLoginScope: () => string;
  store: AuthStorePort;
};

export function createAuthStoreEvents(options: AuthStoreEventOptions) {
  let trustedDeviceRecoveryPromise: Promise<boolean> | null = null;

  const recoverTrustedDeviceSessionAfterExpiry = () => {
    const backendPath = getRuntimeConfig().backendPath;
    if (!getTrustedCredential(backendPath)) return;
    const status = options.store.getState().status;
    if (trustedDeviceRecoveryPromise || status === "unavailable") return;
    trustedDeviceRecoveryPromise = options.store.getState().silentLogin()
      .catch(() => false)
      .finally(() => { trustedDeviceRecoveryPromise = null; });
  };

  const applyExternalAuthStorageChange = async (oldValue: string | null): Promise<void> => {
    const backendPath = getRuntimeConfig().backendPath;
    let shouldHydrate = false;
    await withAuthSessionMutationLock(backendPath, () => {
      const previous = parseStoredAuthTokens(oldValue, backendPath);
      const tokens = getStoredAuthTokens(backendPath);
      if (
        previous?.sessionId !== tokens.sessionId
        || Boolean(previous?.accessToken && hasSessionRefresh(previous))
          !== Boolean(tokens.accessToken && hasSessionRefresh(tokens))
      ) options.cancelTrustedRecovery();
      if (!tokens.accessToken || !hasSessionRefresh(tokens)) {
        options.store.setState(anonymousAuthState);
        return;
      }
      if (previous?.sessionId && previous.sessionId === tokens.sessionId) {
        options.store.setState({
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          error: null,
        });
        return;
      }
      options.store.setState(unverifiedAuthSession(tokens));
      shouldHydrate = true;
    });
    if (shouldHydrate) await options.store.getState().hydrate();
  };

  const applyExternalTrustedCredentialChange = async () => {
    await withAuthSessionMutationLock(getRuntimeConfig().backendPath, options.cancelTrustedRecovery);
  };

  const install = () => {
    if (typeof window === "undefined") return;
    window.addEventListener("app-config-changed", () => {
      const activeScope = options.getActiveSilentLoginScope();
      if (
        activeScope
        && normalizeBackendScope(getRuntimeConfig().backendPath) !== activeScope
      ) options.cancelTrustedRecovery();
    });
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, () => {
      const backendPath = getRuntimeConfig().backendPath;
      if (getTrustedCredential(backendPath)) {
        recoverTrustedDeviceSessionAfterExpiry();
        return;
      }
      options.store.setState({
        user: null,
        accessToken: "",
        refreshToken: "",
        isAuthenticated: false,
        hydrated: true,
        status: "anonymous",
        error: { message: "登录已过期", timestamp: Date.now() },
      });
    });
    window.addEventListener(AUTH_TOKEN_CHANGED_EVENT, () => {
      const backendPath = getRuntimeConfig().backendPath;
      const tokens = getStoredAuthTokens(backendPath);
      if (!tokens.accessToken || !hasSessionRefresh(tokens)) {
        const status = options.store.getState().status;
        const hydrating = status === "hydrating";
        const waitingForRetry = status === "unavailable" && Boolean(getTrustedCredential(backendPath));
        options.store.setState({
          user: null,
          accessToken: "",
          refreshToken: "",
          isAuthenticated: false,
          hydrated: !hydrating,
          status: hydrating ? "hydrating" : waitingForRetry ? "unavailable" : "anonymous",
        });
        return;
      }
      options.store.setState({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken });
    });
    window.addEventListener("storage", (event) => {
      if (event.key === TRUSTED_CREDENTIAL_STORAGE_KEY) {
        void applyExternalTrustedCredentialChange();
        return;
      }
      if (event.key !== AUTH_TOKEN_BLOB_STORAGE_KEY) return;
      void applyExternalAuthStorageChange(
        event.key === AUTH_TOKEN_BLOB_STORAGE_KEY ? event.oldValue : null,
      );
    });
  };

  return { applyExternalAuthStorageChange, install };
}
