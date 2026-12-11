import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { publicBrand } from "~/branding/publicBrand";
import { updateAndroidRealtimePolicy } from "~/lib/android-native-realtime";
import { usesAndroidNativeSession } from "~/lib/android-native-session";
import type { PushPreviewLevel } from "~/lib/api";
import { request } from "~/lib/api/core";
import type { AccountNotificationSettings } from "~/lib/api/settings";
import { setNativeNotificationScope } from "~/lib/nativeNotifications";
import { disconnectWebPush, syncWebPushSubscription } from "~/lib/webPush";
import { clearDocumentUnreadSignal } from "./documentUnreadSignal";
import { createNotificationPrivacyRequestFence, subscribeNotificationPrivacy } from "./notificationPrivacy";
import { useNativeNotificationLifecycle } from "./useNativeNotificationLifecycle";

type AccountNotificationPrivacyScope = {
  backendPath: string;
  accountId: string;
  sessionId: string;
  ready: boolean;
  allowed: boolean;
  local: boolean;
  connectedScopeKey: string;
  roleNamesRef: RefObject<Map<number, string>>;
};

export function useAccountNotificationPrivacy({
  backendPath, accountId, sessionId, ready, allowed, local, connectedScopeKey, roleNamesRef,
}: AccountNotificationPrivacyScope) {
  const previewLevelRef = useRef<PushPreviewLevel>("off");
  const [previewLevel, setPreviewLevel] = useState<PushPreviewLevel>("off");
  const policyAllowedRef = useRef(false);
  policyAllowedRef.current = allowed && ready;
  const privacyRequestIdRef = useRef(0);
  const syncNativePolicy = useCallback((level: PushPreviewLevel) => {
    if (!usesAndroidNativeSession()) return;
    void updateAndroidRealtimePolicy({
      allowed: policyAllowedRef.current, previewLevel: level,
      brand: publicBrand.public_name, roleNames: Object.fromEntries(roleNamesRef.current),
    }).catch(() => {});
  }, [roleNamesRef]);
  const applyPreview = useCallback((level: PushPreviewLevel) => {
    previewLevelRef.current = level;
    if (level === "off") clearDocumentUnreadSignal();
    setPreviewLevel(level);
    syncNativePolicy(level);
  }, [syncNativePolicy]);

  const nativePlatformRef = useNativeNotificationLifecycle({
    allowed, local, ready, backendPath, accountId, sessionId, notificationsEnabled: previewLevel !== "off",
  });
  const roleNames = roleNamesRef.current;
  useEffect(() => {
    syncNativePolicy(previewLevelRef.current);
  }, [allowed, ready, connectedScopeKey, local, roleNames, syncNativePolicy]);

  useEffect(() => {
    const clearWhenVisible = () => {
      if (document.visibilityState === "visible") clearDocumentUnreadSignal();
    };
    window.addEventListener("focus", clearWhenVisible);
    document.addEventListener("visibilitychange", clearWhenVisible);
    return () => {
      window.removeEventListener("focus", clearWhenVisible);
      document.removeEventListener("visibilitychange", clearWhenVisible);
      clearDocumentUnreadSignal();
    };
  }, []);

  useEffect(() => {
    const requestId = ++privacyRequestIdRef.current;
    applyPreview("off");
    if (!allowed || !ready || !backendPath || !accountId) return;
    let cancelled = false;
    const syncBrowser = (level: PushPreviewLevel) => {
      if (local) return;
      const sync = level === "off" ? disconnectWebPush : syncWebPushSubscription;
      void sync(backendPath).catch(() => {});
    };
    const unsubscribe = subscribeNotificationPrivacy(backendPath, accountId, (level) => {
      if (level !== previewLevelRef.current || level === "off") void setNativeNotificationScope("").catch(() => {});
      applyPreview(level);
      syncBrowser(level);
    });
    const requestFence = createNotificationPrivacyRequestFence(backendPath, accountId);
    const applyFetched = (level: PushPreviewLevel) => {
      if (cancelled || requestId !== privacyRequestIdRef.current) return;
      requestFence.apply(level, next => {
        applyPreview(next);
        syncBrowser(next);
        if (next === "off") void setNativeNotificationScope("").catch(() => {});
      });
    };
    void request<Pick<AccountNotificationSettings, "push_preview_level">>("/notifications/privacy", {
      backendPath, expectedSessionId: sessionId,
    }).then(preferences => applyFetched(preferences.push_preview_level ?? "off")).catch(() => applyFetched("off"));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [accountId, allowed, applyPreview, backendPath, local, ready, sessionId]);

  return { previewLevelRef, nativePlatformRef };
}
