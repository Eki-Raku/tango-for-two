import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { getStoredAuthTokenSnapshot } from "~/lib/auth-tokens";
import { installNativeDeepLinkBridge } from "~/lib/nativeDeepLink";
import { installNotificationClick, nativeNotificationPlatform } from "~/lib/nativeNotifications";
import { useAuthStore } from "~/stores/authStore";
import { notificationBelongsToAccount } from "./notificationTarget";

/** The native queues are destructive reads. Their owner must outlive page transitions. */
export function useNativeEntryNavigation() {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const accountId = useAuthStore(state => state.user?.user_id);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const backendScope = useAuthStore(() => getStoredAuthTokenSnapshot().backendScope);
  const ready = useAuthStore(state => state.hydrated && state.isAuthenticated
    && state.user?.account_status === "active" && state.user.is_active);

  useEffect(() => {
    if (!ready || !accountId || !sessionId || !backendScope) return;
    let active = true;
    const current = () => {
      const auth = useAuthStore.getState();
      const tokens = getStoredAuthTokenSnapshot();
      return active && auth.hydrated && auth.isAuthenticated && auth.user?.user_id === accountId
        && auth.user.is_active && auth.user.account_status === "active"
        && tokens.backendScope === backendScope && tokens.sessionId === sessionId;
    };
    const stopLinks = installNativeDeepLinkBridge(route => {
      if (current()) void navigateRef.current(route);
    });
    let stopNotifications: (() => void) | undefined;
    void nativeNotificationPlatform().then(async platform => {
      if (!platform || !current()) return;
      const stop = await installNotificationClick(target => {
        if (current() && notificationBelongsToAccount(target, backendScope, String(accountId))) {
          void navigateRef.current("/chat", { state: { nativeNotificationTarget: target } });
        }
      });
      if (active) stopNotifications = stop;
      else stop();
    }).catch(() => {});
    return () => { active = false; stopLinks(); stopNotifications?.(); };
  }, [ready, accountId, backendScope, sessionId]);
}
