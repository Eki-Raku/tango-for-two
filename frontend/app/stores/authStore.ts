import { create } from "zustand";
import { devtools } from "zustand/middleware";

import {
  authApi,
  type AuthChannel,
  type AuthPurpose,
  type AuthUserProfile,
  type SendCodeResponse,
} from "~/lib/api/auth";
import { errorUserMessage } from "~/lib/api-error";
import { notifyTrustedSessionRecovered } from "~/lib/auth-session";
import {
  AuthSessionMutationLockUnavailableError,
  withAuthSessionMutationLock,
} from "~/lib/auth-session-mutation";
import {
  clearStoredAuthTokens,
  discardUnusableStoredAuthTokensWithinMutationLock,
  getStoredAuthTokenSnapshot,
  getStoredAuthTokens,
  hasSessionRefresh,
  setStoredAuthTokens,
} from "~/lib/auth-tokens";
import {
  clearTrustedCredential,
  discardUnusableTrustedCredentialWithinMutationLock,
  getDeviceContext,
  getStoredDeviceId,
  getTrustedCredential,
  setTrustedCredential,
} from "~/lib/device-identity";
import { getRuntimeConfig, loadRuntimeConfig } from "~/lib/runtime-config";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { invalidateNativeGameSession, readNativeGameProfile, readNativeTrustVersion, rememberNativeGameProfile, restoreNativeGameCredentials } from "~/lib/native-game-auth";
import { isNativeGame } from "~/lib/native-game-runtime";
import type { StoreError } from "./utils";
import { createAuthStoreEvents } from "./authStoreEvents";
import {
  authProbe,
  authStorageIntentIsCurrent,
  bumpSilentLoginGeneration,
  anonymousAuthState,
  unverifiedAuthSession,
  captureAuthStorageIntent,
  cancelPendingTrustedDeviceRecovery,
  getActiveSilentLoginIntent,
  getActiveSilentLoginScope,
  getSilentLoginGeneration,
  getSilentLoginInFlight,
  isNativeOfflineAuthError,
  isTransientAuthError,
  runLoadProfile,
  runLogin,
  runLogout,
  runRefresh,
  runRegister,
  runSendCode,
  runUpdateUser,
  setActiveSilentLoginIntent,
  setSilentLoginInFlight,
  silentLoginIntentIsCurrent,
  storeError,
  type SilentLoginIntent,
} from "./authStoreDomain";

export type AuthStatus = "idle" | "hydrating" | "loading" | "authenticated" | "anonymous" | "unavailable";
export type RegistrationOutcome = { registration_status: "registered" };

export type AuthState = {
  user: AuthUserProfile | null;
  accessToken: string;
  refreshToken: string;
  isAuthenticated: boolean;
  hydrated: boolean;
  status: AuthStatus;
  error: StoreError | null;
  sendCode: (target: string, channel: AuthChannel, purpose: AuthPurpose) => Promise<SendCodeResponse>;
  register: (payload: { target: string; channel: AuthChannel; code: string; user_name?: string; remember_device?: boolean }) => Promise<RegistrationOutcome>;
  login: (payload: {
    target: string;
    channel: AuthChannel;
    code: string;
    remember_device?: boolean;
    device_id?: string;
    device_fingerprint?: unknown;
    device_label?: string;
  }) => Promise<void>;
  silentLogin: () => Promise<boolean>;
  logout: (scope?: "current" | "all") => Promise<void>;
  refresh: () => Promise<boolean>;
  loadProfile: () => Promise<AuthUserProfile | null>;
  hydrate: () => Promise<void>;
  updateUser: (patch: Partial<AuthUserProfile>) => void;
  clearError: () => void;
};


let hydrationAttempt = 0;

export const useAuthStore = create<AuthState>()(
  devtools(
    (set, get) => ({
      user: null,
      accessToken: "",
      refreshToken: "",
      isAuthenticated: false,
      hydrated: false,
      status: "idle",
      error: null,

        sendCode: async (target, channel, purpose) => runSendCode(set, get, target, channel, purpose),

        register: async (payload) => runRegister(set, get, payload, { applyExternalAuthStorageChange }),

        login: async (payload) => runLogin(set, get, payload, { applyExternalAuthStorageChange }),

      silentLogin: async () => {
        const inFlightAttempt = getSilentLoginInFlight();
        if (inFlightAttempt) {
          authProbe("silent-login.joined-existing-recovery");
          return inFlightAttempt;
        }
        const generation = bumpSilentLoginGeneration();
        const attempt = (async (): Promise<boolean> => {
          await loadRuntimeConfig();
        if (generation !== getSilentLoginGeneration()) {
            authProbe("silent-login.discarded-before-request");
            return false;
          }
          const backendPath = getRuntimeConfig().backendPath;
          const backendScope = normalizeBackendScope(backendPath);
          if (!backendScope) return false;
          if (isNativeGame()) {
            try {
              const trustVersion = await readNativeTrustVersion(backendPath);
              if (generation !== getSilentLoginGeneration()) return false;
              setTrustedCredential(trustVersion, backendPath);
            } catch (error) {
              if (generation === getSilentLoginGeneration()) {
                set({ hydrated: true, status: "unavailable", error: storeError(error, "暂时无法读取本机信任状态") });
              }
              return false;
            }
          }
          const trustedCredential = getTrustedCredential(backendPath);
          if (!trustedCredential) return false;
          const tokenSnapshotAtStart = getStoredAuthTokenSnapshot();
          const tokensAtStart = tokenSnapshotAtStart.backendScope === backendScope
            ? tokenSnapshotAtStart
            : { accessToken: "", refreshToken: "", sessionId: "", tokenVersion: 0 };
          const intent: SilentLoginIntent = {
            generation,
            backendScope,
            tokenBackendScope: tokenSnapshotAtStart.backendScope,
            trustedCredential,
            sessionId: tokensAtStart.sessionId,
            tokenVersion: tokensAtStart.tokenVersion,
            hasTokenPair: Boolean(tokensAtStart.accessToken && hasSessionRefresh(tokensAtStart)),
          };
        setActiveSilentLoginIntent(intent);
          set({ hydrated: false, status: "hydrating", error: null });
          authProbe("silent-login.start", {
            hasTrustedCredential: true,
            hasDeviceId: Boolean(getStoredDeviceId()),
          });
          try {
            const deviceContext = getDeviceContext();
            const result = await authApi.silentLogin({
              ...deviceContext,
              trusted_credential: trustedCredential,
            }, backendPath);
            if (!result) {
              await withAuthSessionMutationLock(backendPath, () => {
                if (!silentLoginIntentIsCurrent(intent)) return;
                set({ hydrated: true, status: get().isAuthenticated ? "authenticated" : "anonymous" });
              });
              return false;
            }
            const committed = await withAuthSessionMutationLock(backendPath, () => {
              if (!silentLoginIntentIsCurrent(intent)) return false;
              setTrustedCredential(result.trusted_session, backendPath);
              const tokens = setStoredAuthTokens({
                accessToken: result.access_token,
                refreshToken: result.refresh_token,
                sessionId: result.session_id,
              }, backendPath, {
                beforeChangeEvents: notifyTrustedSessionRecovered,
              });
              set({
                user: result.user,
                accessToken: tokens.accessToken,
                refreshToken: tokens.refreshToken,
                isAuthenticated: true,
                hydrated: true,
                status: "authenticated",
                error: null,
              });
              return true;
            });
            if (!committed) {
              await invalidateNativeGameSession({ backendScope, sessionId: result.session_id }).catch(() => {});
              authProbe("silent-login.discarded-after-cancel");
              return false;
            }
            await rememberNativeGameProfile(backendPath, result.user).catch(() => {});
            authProbe("silent-login.succeeded");
            return true;
          } catch (error) {
            authProbe("silent-login.failed", {
              message: errorUserMessage(error, "静默登录失败"),
            });
            if (error instanceof AuthSessionMutationLockUnavailableError) {
              set({
                hydrated: true,
                status: "unavailable",
                error: storeError(error, "暂时无法安全更新登录状态"),
              });
              return false;
            }
            if (isTransientAuthError(error)) {
              const applied = await withAuthSessionMutationLock(backendPath, () => {
                if (!silentLoginIntentIsCurrent(intent)) return false;
                set({
                  hydrated: true,
                  status: "unavailable",
                  error: storeError(error, "暂时无法连接服务"),
                });
                return true;
              });
              if (!applied) authProbe("silent-login.failure-discarded-after-cancel");
              return false;
            }
            const outcome = await withAuthSessionMutationLock(backendPath, () => {
              if (!silentLoginIntentIsCurrent(intent)) return "discarded" as const;
              const latestCredential = getTrustedCredential(backendPath);
              const latestTokens = getStoredAuthTokens(backendPath);
              const trustedCredentialWasRotated = (
                Boolean(latestCredential) && latestCredential !== trustedCredential
              );
              const newerTokenPairWasPersisted = (
                Boolean(latestTokens.accessToken && hasSessionRefresh(latestTokens))
                && latestTokens.tokenVersion !== intent.tokenVersion
              );
              if (trustedCredentialWasRotated || newerTokenPairWasPersisted) {
                return "preserved" as const;
              }
              clearTrustedCredential();
              clearStoredAuthTokens();
              set(anonymousAuthState);
              return "cleared" as const;
            });
            if (outcome === "preserved") {
              authProbe("silent-login.stale-failure-preserved");
              return true;
            }
            if (outcome === "discarded") {
              authProbe("silent-login.failure-discarded-after-cancel");
            }
            return false;
          }
        })();
        setSilentLoginInFlight(attempt);
        void attempt.finally(() => {
          if (getSilentLoginInFlight() === attempt) {
            setSilentLoginInFlight(null);
          }
          if (getActiveSilentLoginIntent()?.generation === generation) {
            setActiveSilentLoginIntent(null);
          }
        });
        return attempt;
      },

        logout: async (scope = "current") => runLogout(set, get, scope, { applyExternalAuthStorageChange }),

        refresh: async () => runRefresh(set, get),

        loadProfile: async () => runLoadProfile(set, get),

      hydrate: async () => {
        if ((get().hydrated && get().status !== "unavailable") || get().status === "hydrating") return;
        const attempt = ++hydrationAttempt;
        let failure: unknown;
        set({ status: "hydrating" });
        try {
          await loadRuntimeConfig();
          const { backendPath: resolvedBackendPath, configurationError } = getRuntimeConfig();
          if (!resolvedBackendPath) {
            set({ hydrated: true, status: "unavailable", error: storeError(null, configurationError) });
            return;
          }
          try {
            await withAuthSessionMutationLock(resolvedBackendPath, () => {
              discardUnusableStoredAuthTokensWithinMutationLock();
              discardUnusableTrustedCredentialWithinMutationLock();
            });
          } catch (error) {
            if (!(error instanceof AuthSessionMutationLockUnavailableError)) throw error;
            const authenticated = get().isAuthenticated && Boolean(get().user);
            set({
              hydrated: true,
              status: authenticated ? "authenticated" : "unavailable",
              error: storeError(error, "暂时无法安全读取登录状态"),
            });
            return;
          }
          if (!getStoredAuthTokens(resolvedBackendPath).sessionId) {
            await restoreNativeGameCredentials(resolvedBackendPath).catch(() => undefined);
          }
          if (isNativeGame()) {
            const intent = captureAuthStorageIntent(resolvedBackendPath);
            const version = await readNativeTrustVersion(resolvedBackendPath).catch(() => null);
            if (version !== null) await withAuthSessionMutationLock(resolvedBackendPath, () => {
              if (authStorageIntentIsCurrent(intent)) setTrustedCredential(version, resolvedBackendPath);
            });
          }
          let tokens = getStoredAuthTokens(resolvedBackendPath);
          authProbe("hydrate.start", {
            hasAccessToken: Boolean(tokens.accessToken),
            hasRefreshToken: hasSessionRefresh(tokens),
            hasTrustedCredential: Boolean(getTrustedCredential(resolvedBackendPath)),
            accessTokenLength: tokens.accessToken.length,
            refreshTokenLength: tokens.refreshToken.length,
            accessTokenSegments: tokens.accessToken ? tokens.accessToken.split(".").length : 0,
            hasSessionId: Boolean(tokens.sessionId),
          });
          set({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken });
          if (tokens.accessToken && hasSessionRefresh(tokens)) {
            if (!tokens.sessionId) {
              // A token pair without a server session identity cannot own any
              // account-scoped business state. Never refresh or profile it;
              // only a backend-bound trusted credential may establish a new
              // session through the controlled silent-login path.
              authProbe("hydrate.sidless-session.discarded");
              const sidlessIntent = captureAuthStorageIntent(resolvedBackendPath);
              const discarded = await withAuthSessionMutationLock(resolvedBackendPath, () => {
                if (!authStorageIntentIsCurrent(sidlessIntent)) return false;
                const latest = getStoredAuthTokens(resolvedBackendPath);
                if (!latest.accessToken || !hasSessionRefresh(latest) || latest.sessionId) return false;
                clearStoredAuthTokens();
                return true;
              });
              if (!discarded) {
                const latest = getStoredAuthTokens(resolvedBackendPath);
                set(unverifiedAuthSession(latest));
                await get().hydrate();
                return;
              }
              tokens = getStoredAuthTokens(resolvedBackendPath);
              set({ accessToken: "", refreshToken: "" });
              if (getTrustedCredential(resolvedBackendPath)) {
                const recovered = await get().silentLogin();
                if (recovered && get().isAuthenticated && get().user) return;
                if (get().status !== "hydrating") return;
              }
              set(anonymousAuthState);
              return;
            }
            const profileSessionId = tokens.sessionId;
            const readReplacementSession = async (latestTokens: ReturnType<typeof getStoredAuthTokens>) => {
              if (latestTokens.accessToken && hasSessionRefresh(latestTokens) && latestTokens.sessionId) {
                set(unverifiedAuthSession(latestTokens));
                await get().hydrate();
              } else {
                set(anonymousAuthState);
              }
            };
            try {
              const user = await authApi.profile(resolvedBackendPath);
              const latestTokens = getStoredAuthTokens(resolvedBackendPath);
              if (latestTokens.sessionId !== profileSessionId) {
                await readReplacementSession(latestTokens);
                return;
              }
              set({
                user,
                isAuthenticated: true,
                hydrated: true,
                status: "authenticated",
                error: null,
              });
              void rememberNativeGameProfile(resolvedBackendPath, user).catch(() => {});
              authProbe("hydrate.profile.succeeded");
              return;
            } catch (error) {
              const latestTokens = getStoredAuthTokens(resolvedBackendPath);
              if (latestTokens.sessionId !== profileSessionId) {
                await readReplacementSession(latestTokens);
                return;
              }
              const authError = error as { errorCode?: unknown; httpStatus?: unknown };
              authProbe("hydrate.profile.failed", {
                message: errorUserMessage(error, "账号状态读取失败"),
                errorCode: authError.errorCode || null,
                httpStatus: authError.httpStatus || null,
              });
              if (isTransientAuthError(error) || isNativeOfflineAuthError(error)) {
                const user = isNativeOfflineAuthError(error)
                  ? await readNativeGameProfile(resolvedBackendPath, profileSessionId).catch(() => null)
                  : null;
                const current = getStoredAuthTokens(resolvedBackendPath);
                if (current.sessionId !== profileSessionId) return;
                if (user) {
                  set({
                    user,
                    accessToken: current.accessToken,
                    refreshToken: current.refreshToken,
                    isAuthenticated: true,
                    hydrated: true,
                    status: "authenticated",
                    error: null,
                  });
                  return;
                }
                set({
                  user: null,
                  accessToken: tokens.accessToken,
                  refreshToken: tokens.refreshToken,
                  isAuthenticated: false,
                  hydrated: true,
                  status: "unavailable",
                  error: storeError(error, "暂时无法连接服务"),
                });
                return;
              }
              if (!isNativeGame() || authError.httpStatus === 403) {
                await invalidateNativeGameSession(getStoredAuthTokenSnapshot()).catch(() => {});
              }
              if (getStoredAuthTokens(resolvedBackendPath).sessionId !== profileSessionId) return;
              set({
                user: null,
                accessToken: "",
                refreshToken: "",
                isAuthenticated: false,
                hydrated: false,
                status: "hydrating",
                error: storeError(error, "登录已过期"),
              });
            }
          }
          const trusted = await get().silentLogin();
          if (!trusted && get().status === "hydrating") {
            set({ hydrated: true, status: "anonymous", error: null });
          }
        } catch (error) {
          failure = error;
        } finally {
          if (attempt === hydrationAttempt && get().status === "hydrating") {
            const authenticated = get().isAuthenticated && Boolean(get().user);
            set({
              hydrated: true,
              status: authenticated ? "authenticated" : "unavailable",
              error: storeError(failure, "暂时无法确认登录状态，请重试"),
            });
          }
        }
      },

      clearError: () => set({ error: null }),

        updateUser: (patch) => runUpdateUser(set, get, patch),
    }),
    { name: "t2-auth-store", enabled: !isNativeGame() && import.meta.env?.DEV },
  ),
);

export const selectAuthUser = (state: AuthState) => state.user;
export const selectIsAuthenticated = (state: AuthState) => state.isAuthenticated;
export const selectAuthHydrated = (state: AuthState) => state.hydrated;
export const selectAuthStatus = (state: AuthState) => state.status;

const authStoreEvents = createAuthStoreEvents({
  cancelTrustedRecovery: cancelPendingTrustedDeviceRecovery,
  getActiveSilentLoginScope,
  store: useAuthStore,
});

export const applyExternalAuthStorageChange = (
  oldValue: string | null,
  _newValue: string | null,
) => authStoreEvents.applyExternalAuthStorageChange(oldValue);

authStoreEvents.install();
