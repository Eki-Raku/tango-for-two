import { currentAccountScopeKey } from "~/lib/account-scope";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { getRuntimeConfig } from "~/lib/runtime-config";
import { useAuthStore } from "../authStore";
import { chatStoreRuntime as rt } from "./chatStoreRuntime";

export type ChatRequestSession = { scopeKey: string; sessionId: string };

export function resolveCurrentChatSessionKey(): string {
  return currentAccountScopeKey(
    getRuntimeConfig().backendPath,
    useAuthStore.getState().user?.user_id,
  );
}

export function chatSessionIsCurrent(requestScopeKey: string): boolean {
  const currentScopeKey = resolveCurrentChatSessionKey();
  return Boolean(requestScopeKey)
    && requestScopeKey === rt.activeRealtimeScopeKey
    && requestScopeKey === currentScopeKey;
}

export function captureCurrentChatRequestSession(): ChatRequestSession | null {
  const sessionId = String(getStoredAuthTokens().sessionId || "").trim();
  const scopeKey = resolveCurrentChatSessionKey();
  if (!sessionId || !scopeKey || scopeKey !== rt.activeRealtimeScopeKey) return null;
  return { scopeKey, sessionId };
}
