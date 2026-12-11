import { invoke } from "@tauri-apps/api/core";
import { makeApiErrorFromPayload, makeNetworkError, type ApiEnvelope } from "~/lib/api-error";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { getDeviceContext, getTrustedCredential } from "~/lib/device-identity";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { isNativeGame } from "~/lib/native-game-runtime";
import { request, requestForm, type ThemeAccent } from "./core";

export type AuthChannel = "email" | "sms";
export type AuthPurpose = "register" | "login";
export type AuthUserRole = string;
export type AuthAccountStatus = "active" | "suspended" | "closing" | "closed";
export type AuthGender = "female" | "male" | "non_binary" | "undisclosed" | null;
export type AuthUserProfile = {
  is_owner?: boolean;
  user_id: string;
  email: string | null;
  phone: string | null;
  user_name: string;
  gender: AuthGender;
  role: AuthUserRole;
  account_status: AuthAccountStatus;
  theme: ThemeAccent | string;
  theme_accent: ThemeAccent;
  role_id: number | null;
  backend_path: string | null;
  avatar_url: string | null;
  chat_background_url: string | null;
  user_timezone: string | null;
  display_timezone: string | null;
  is_verified: boolean;
  is_active: boolean;
  created_at: string | null;
  last_login_at: string | null;
};
export type AuthContext = {
  authenticated: boolean;
  anonymous: boolean;
  mode: string;
  user: AuthUserProfile | null;
};
export type AuthTokenResponse = {
  access_token: string;
  refresh_token?: string;
  refresh_cookie?: boolean;
  token_type: "Bearer";
  expires_in: number;
  refresh_expires_in: number;
  session_id: string;
  user: AuthUserProfile;
  trusted_session?: string;
};
export type AuthRegistrationResponse = AuthTokenResponse;
export type AuthRefreshResponse = {
  access_token: string;
  refresh_token?: string;
  refresh_cookie?: boolean;
  token_type: "Bearer";
  expires_in: number;
  refresh_expires_in: number;
  session_id: string;
};
export type SendCodeResponse = {
  target: string;
  channel: AuthChannel;
  purpose: AuthPurpose;
  expires_in: number;
  cooldown_seconds: number;
};
export type ReauthCodeResponse = {
  target_masked: string;
  channel: AuthChannel;
  expires_in: number;
  cooldown_seconds: number;
};
export type ReauthTokenResponse = {
  reauth_token: string;
  expires_in: number;
};
export type ReauthAssertionResponse = {
  challenge_required: boolean;
  reauth_token?: string;
  expires_in?: number;
  channel?: AuthChannel;
  target_masked?: string;
};
export type TrustedDeviceSummary = {
  id: number;
  device_id: string;
  device_label: string;
  last_ip: string;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
};
export type AuthSessionSummary = {
  session_id: string;
  device_label: string;
  device_summary: string;
  current: boolean;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  last_ip: string;
  user_agent: string;
};
export type SilentLoginPayload = {
  device_id: string;
  device_fingerprint: unknown;
  trusted_credential: string;
};

async function nativeAuth(
  action: "register" | "login" | "recover",
  input: object,
  backendPath = getRuntimeConfig().backendPath,
): Promise<AuthTokenResponse | null> {
  const backendScope = normalizeBackendScope(backendPath);
  const reply = await invoke<{ httpStatus: number; envelope: ApiEnvelope } | null>("native_auth_exchange", {
    backendScope, action, input,
  }).catch((error: unknown) => {
    if (String(error) === "native_realtime_forbidden") {
      throw makeApiErrorFromPayload({ data: { error_code: "AUTH-1013" } }, 401);
    }
    throw makeNetworkError();
  });
  if (!reply) return null;
  if (reply.httpStatus >= 200 && reply.httpStatus < 300 && reply.envelope.code === 200) {
    return reply.envelope.data as AuthTokenResponse;
  }
  throw makeApiErrorFromPayload(reply.envelope, reply.httpStatus);
}

async function nativeSignIn(
  action: "register" | "login", input: object, backendPath?: string,
): Promise<AuthTokenResponse> {
  const result = await nativeAuth(action, input, backendPath);
  if (!result) throw makeNetworkError();
  return result;
}

function previousBrowserSession(backendPath?: string) {
  return {
    previous_session_id: getStoredAuthTokens(backendPath).sessionId,
    trusted_session: getTrustedCredential(backendPath),
  };
}

export const authApi = {
  sendCode(target: string, channel: AuthChannel, purpose: AuthPurpose, backendPath?: string) {
    return request<SendCodeResponse>("/auth/code/send", {
      method: "POST",
      skipAuth: true,
      backendPath,
      body: { target, channel, purpose, ...getDeviceContext() },
    });
  },
  register(
    payload: { target: string; channel: AuthChannel; code: string; user_name?: string; remember_device?: boolean },
    backendPath?: string,
  ) {
    if (isNativeGame()) return nativeSignIn("register", { ...getDeviceContext(), ...payload }, backendPath);
    return request<AuthRegistrationResponse>("/auth/register", {
      method: "POST",
      skipAuth: true,
      browserSession: true,
      backendPath,
      body: { ...getDeviceContext(), ...payload, ...previousBrowserSession(backendPath) },
    });
  },
  login(payload: {
    target: string;
    channel: AuthChannel;
    code: string;
    remember_device?: boolean;
    device_id?: string;
    device_fingerprint?: unknown;
    device_label?: string;
  }, backendPath?: string) {
    if (isNativeGame()) return nativeSignIn("login", { ...getDeviceContext(), ...payload }, backendPath);
    return request<AuthTokenResponse>("/auth/login", {
      method: "POST",
      skipAuth: true,
      browserSession: true,
      backendPath,
      body: { ...getDeviceContext(), ...payload, ...previousBrowserSession(backendPath) },
    });
  },
  silentLogin(payload: SilentLoginPayload, backendPath?: string) {
    const { trusted_credential, ...device } = payload;
    if (isNativeGame()) {
      return nativeAuth("recover", { ...device, trust_version: trusted_credential }, backendPath);
    }
    return request<AuthTokenResponse>("/auth/silent-login", {
      method: "POST",
      skipAuth: true,
      browserSession: true,
      backendPath,
      body: { ...device, ...previousBrowserSession(backendPath), trusted_session: trusted_credential },
    });
  },
  refresh(refreshToken: string, backendPath?: string) {
    return request<AuthRefreshResponse>("/auth/refresh", {
      method: "POST",
      skipAuth: true,
      browserSession: !isNativeGame(),
      backendPath,
      body: isNativeGame() ? { refresh_token: refreshToken } : { session_id: getStoredAuthTokens(backendPath).sessionId },
    });
  },
  profile(backendPath?: string) {
    return request<AuthUserProfile>("/auth/profile", { method: "GET", backendPath });
  },
  updateProfile(payload: {
    user_name?: string;
    gender?: AuthGender;
    user_timezone?: string | null;
    display_timezone?: string | null;
  }) {
    return request<AuthUserProfile>("/auth/profile", {
      method: "PATCH",
      body: payload,
    });
  },
  updateTimezones(payload: { user_timezone: string | null; display_timezone: string | null }) {
    return request<AuthUserProfile>("/auth/profile", {
      method: "PATCH",
      body: payload,
    });
  },
  sendContactCode(target: string, channel: AuthChannel) {
    return request<ReauthCodeResponse>("/auth/contact/code/send", {
      method: "POST",
      body: { target, channel },
    });
  },
  verifyContact(payload: { target: string; channel: AuthChannel; code: string }) {
    return request<AuthUserProfile>("/auth/contact/verify", {
      method: "POST",
      body: payload,
    });
  },
  deleteContact(channel: AuthChannel) {
    return request<AuthUserProfile>(`/auth/contact/${channel}`, { method: "DELETE" });
  },
  context() {
    return request<AuthContext>("/auth/context", { method: "GET" });
  },
  trustedDevices() {
    return request<TrustedDeviceSummary[]>("/auth/trusted-devices", { method: "GET" });
  },
  revokeTrustedDevice(deviceId: number) {
    return request<{ ok: boolean }>(`/auth/trusted-devices/${deviceId}`, { method: "DELETE" });
  },
  sessions() {
    return request<AuthSessionSummary[]>("/auth/sessions", { method: "GET" });
  },
  revokeOtherSessions() {
    return request<{ ok: boolean; revoked_count: number }>("/auth/sessions/revoke-others", { method: "POST", body: {} });
  },
  revokeSession(sessionId: string) {
    return request<{ ok: boolean }>(`/auth/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  },
  logout(scope: "current" | "all" = "current", expectedSessionId?: string, backendPath?: string) {
    return request<{ ok: boolean }>("/auth/logout", {
      method: "POST", browserSession: !isNativeGame(),
      body: { scope, ...(!isNativeGame() && { trusted_session: getTrustedCredential(backendPath) }) },
      expectedSessionId, backendPath,
    });
  },
  uploadAvatar(file: File) {
    const formData = new FormData();
    formData.append("file", file);
    return requestForm<{ avatar_url: string }>("/auth/avatar", formData);
  },
  deleteAvatar() {
    return request<{ ok: boolean }>("/auth/avatar/delete", { method: "POST" });
  },
};


// ========== 聊天相关 API ==========
