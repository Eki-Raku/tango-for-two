import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { request } from "~/lib/api/core";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { usesAndroidNativeSession } from "~/lib/android-native-session";
import { type NativeNotificationPlatform, nativeNotificationPlatform, NATIVE_NOTIFICATION_PERMISSION_EVENT, setNativeNotificationScope } from "~/lib/nativeNotifications";
import { useAuthStore, useRoleStore } from "~/stores";
import { notificationAccountScope, notificationBelongsToAccount, parseNotificationTarget } from "./notificationTarget";

/** Presence describes a native session that can currently receive messages. */
export function useNativeNotificationLifecycle({ allowed, local = false, ready, backendPath, accountId, sessionId, notificationsEnabled }: {
  allowed: boolean; local?: boolean; ready: boolean; backendPath: string; accountId: string; sessionId: string; notificationsEnabled: boolean;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const platformRef = useRef<NativeNotificationPlatform | null>(null);
  const consumedLocationRef = useRef("");
  useEffect(() => {
    const bridge = window.T2NativeBridge;
    if (!bridge?.setBackgroundMessagingEnabled) return;
    const update = () => {
      // Android checks Activity visibility and OS permission before starting.
      // Android原生任务持有收信流，服务只提供明确可见的后台运行生命周期。
      void bridge.setBackgroundMessagingEnabled!(Boolean(allowed && ready && notificationsEnabled && accountId
        && accountId === String(useAuthStore.getState().user?.user_id || "")
        && getStoredAuthTokens().sessionId === sessionId)).catch(() => {});
    };
    const resume = () => { if (!document.hidden) update(); };
    update();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener(NATIVE_NOTIFICATION_PERMISSION_EVENT, update);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener(NATIVE_NOTIFICATION_PERMISSION_EVENT, update);
      void bridge.setBackgroundMessagingEnabled!(false).catch(() => {});
    };
  }, [allowed, local, ready, notificationsEnabled, backendPath, accountId, sessionId]);
  useEffect(() => {
    const state = location.state as { nativeNotificationTarget?: unknown } | null;
    if (!allowed || !ready || location.pathname !== "/chat" || !state?.nativeNotificationTarget
      || consumedLocationRef.current === location.key) return;
    consumedLocationRef.current = location.key;
    const target = parseNotificationTarget(state.nativeNotificationTarget);
    const { nativeNotificationTarget: _, ...rest } = state;
    if (!target || !notificationBelongsToAccount(target, backendPath, accountId)
      || getStoredAuthTokens().sessionId !== sessionId) {
      void navigateRef.current("/chat", { replace: true, state: rest });
      return;
    }
    void navigateRef.current("/chat", { replace: true, state: {
      ...rest, nativeNotificationScrollTarget: target, nativeNotificationSessionId: sessionId,
    } });
    // Activate only after navigation commits: cancelling an unsaved-form prompt
    // must leave both the form and the selected role untouched.
    void useRoleStore.getState().activateRole(target.roleId, backendPath).catch(() => {});
  }, [allowed, ready, location.key, location.pathname, location.state, backendPath, accountId, sessionId]);
  useEffect(() => {
    let active = true;
    let connected = false;
    let registered = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let posting: Promise<unknown> | undefined;
    let removing: Promise<unknown> | undefined;
    const abort = new AbortController();
    platformRef.current = null;
    const current = () => active && accountId === String(useAuthStore.getState().user?.user_id || "")
      && getStoredAuthTokens().sessionId === sessionId;
    if (!allowed || !ready || !accountId) {
      void setNativeNotificationScope("").catch(() => {});
      return () => { active = false; };
    }
    const removePresence = () => {
      if (!registered || removing) return;
      // Let an accepted POST finish first so cleanup cannot be overtaken by it.
      removing = Promise.resolve(posting).catch(() => {}).then(() => {
        if (active && connected && !document.hidden && document.hasFocus()) return;
        return request("/notifications/presence", {
          method: "DELETE", backendPath, expectedSessionId: sessionId,
        });
      }).catch(() => {}).finally(() => {
        removing = undefined;
        if (active && connected && !document.hidden && document.hasFocus()) ping();
      });
    };
    const ping = () => {
      const platform = platformRef.current;
      if (local || !current() || !connected || !platform || posting || removing || usesAndroidNativeSession()) return;
      if (platform !== "android" && (document.hidden || !document.hasFocus())) return;
      posting = request("/notifications/presence", {
        method: "POST", body: { platform }, backendPath,
        expectedSessionId: sessionId, signal: abort.signal,
      }).catch(() => {}).finally(() => { posting = undefined; });
    };
    const connectionChanged = (event: Event) => {
      connected = (event as CustomEvent<{ connected: boolean }>).detail?.connected === true;
      if (connected) ping();
      else removePresence();
    };
    const visibilityChanged = () => {
      if (platformRef.current !== "macos" && platformRef.current !== "windows") return;
      if (document.hidden || !document.hasFocus()) removePresence();
      else ping();
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("focus", visibilityChanged);
    window.addEventListener("blur", visibilityChanged);
    window.addEventListener("t2-sse-connection-state", connectionChanged);
    void nativeNotificationPlatform().then(async (platform) => {
      if (!current() || !platform) return;
      platformRef.current = platform;
      registered = !local && !usesAndroidNativeSession();
      await setNativeNotificationScope(notificationAccountScope(backendPath, accountId));
      if (!current()) return;
      ping();
      heartbeat = setInterval(ping, 30_000);
    }).catch(() => {});
    return () => {
      active = false;
      abort.abort();
      if (heartbeat) clearInterval(heartbeat);
      window.removeEventListener("t2-sse-connection-state", connectionChanged);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("focus", visibilityChanged);
      window.removeEventListener("blur", visibilityChanged);
      platformRef.current = null;
      void setNativeNotificationScope("").catch(() => {});
      removePresence();
    };
  }, [allowed, local, ready, backendPath, accountId, sessionId]);
  return platformRef;
}
