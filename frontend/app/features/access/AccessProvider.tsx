import { SETTINGS_CHANGED } from "~/features/settings/settingsResources";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { SceneLink as Link } from "~/components/transition/SceneCut";
import { request } from "~/lib/api/core";
import type { AccessSnapshot, AccessMenu } from "~/lib/api/access";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useAuthStore, selectAuthUser } from "~/stores/authStore";
import { createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import { T2Button } from "~/components/ui/t2-button";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { isNativeGame } from "~/lib/native-game-runtime";
import { nativeGamePermission } from "./nativeGameAccess";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { accessPathPermission, flattenMenus } from "./accessPolicy";

type AccessContextValue = { snapshot: AccessSnapshot | null; can: (code: string) => boolean; canVisit: (path: string) => boolean; refresh: () => Promise<void>; nativeGame: boolean; cloudUnavailable: boolean };
const AccessContext = createContext<AccessContextValue>({ snapshot: null, can: () => false, canVisit: () => false, refresh: async () => {}, nativeGame: false, cloudUnavailable: false });
export const useAccess = () => useContext(AccessContext);

export function AccessProvider({ children }: { children: ReactNode }) {
  const { backendPath } = useAppConfig();
  const user = useAuthStore(selectAuthUser);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  return <ScopedAccess key={createAccountSessionKey({ backendPath, accountId: user?.user_id, sessionId })} backendPath={backendPath} sessionId={sessionId}>{children}</ScopedAccess>;
}

function ScopedAccess({ children, backendPath, sessionId }: { children: ReactNode; backendPath: string; sessionId: string }) {
  const [snapshot, setSnapshot] = useState<AccessSnapshot | null>(null);
  const lastSnapshot = useRef<AccessSnapshot | null>(null);
  const [error, setError] = useState("");
  const [cloudUnavailable, setCloudUnavailable] = useState(false);
  const nativeGame = isNativeGame();
  const controller = useRef<AbortController | null>(null);
  const currentRead = useRef<AbortController | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const lastRefresh = useRef(0);
  const failures = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearRetry = useCallback(() => {
    clearTimeout(retry.current);
    retry.current = undefined;
  }, []);
  const location = useLocation();
  const refresh = useCallback((force = false): Promise<void> => {
    if (inflight.current && !force) return inflight.current;
    if (force) currentRead.current?.abort();
    clearRetry();
    const current = controller.current;
    if (!backendPath || !sessionId || !current || current.signal.aborted) return Promise.resolve();
    const reading = new AbortController(); currentRead.current = reading;
    const signal = AbortSignal.any([current.signal, reading.signal]);
    lastRefresh.current = Date.now();
    const promise = request<AccessSnapshot>("/access/me", { backendPath, expectedSessionId: sessionId, signal })
      .then(data => {
        if (signal.aborted) return;
        lastSnapshot.current = data;
        failures.current = 0;
        setSnapshot(data);
        setError("");
        setCloudUnavailable(false);
      })
      .catch(e => {
        if (signal.aborted) return;
        if (isApiError(e) && (e.httpStatus === 401 || e.httpStatus === 403)) {
          lastSnapshot.current = null;
          setSnapshot(null);
          setCloudUnavailable(false);
          setError(errorUserMessage(e));
          return;
        }
        const offline = isApiError(e) && (e.errorCode === "NETWORK_ERROR" || e.httpStatus === 503);
        if (nativeGame && offline) {
          setCloudUnavailable(true);
        }
        if (lastSnapshot.current || (nativeGame && offline)) {
          setError("");
          const delay = Math.min(30_000, 1_000 * 2 ** Math.min(failures.current++, 5));
          retry.current = setTimeout(() => { void refresh(); }, delay);
          return;
        }
        setError(errorUserMessage(e));
      })
      .finally(() => { if (inflight.current === promise) inflight.current = null; });
    inflight.current = promise;
    return promise;
  }, [backendPath, clearRetry, nativeGame, sessionId]);
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    inflight.current = null;
    void refresh();
    return () => {
      current.abort();
      clearRetry();
    };
  }, [refresh, clearRetry]);
  useEffect(() => {
    if (backendPath && !nativeGame && Date.now() - lastRefresh.current > 1000) void refresh();
  }, [backendPath, location.pathname, location.search, nativeGame, refresh]);
  useEffect(() => {
    const rejected = () => { void refresh(); };
    const changed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const scope = createAccountSessionKey({ backendPath, accountId: useAuthStore.getState().user?.user_id, sessionId });
      if (detail?.scope === scope && ["roles", "menus", "features", "accounts", "members", "groups", "packages", "redemptions"].includes(detail.domain)) void refresh(true);
    };
    window.addEventListener(SETTINGS_CHANGED, changed);
    const focused = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("t2:access-denied", rejected); document.addEventListener("visibilitychange", focused);
    window.addEventListener("online", rejected);
    return () => {
      window.removeEventListener(SETTINGS_CHANGED, changed);
      window.removeEventListener("t2:access-denied", rejected);
      document.removeEventListener("visibilitychange", focused);
      window.removeEventListener("online", rejected);
    };
  }, [refresh, backendPath, nativeGame, sessionId]);
  const can = (code: string) => nativeGame
    ? nativeGamePermission(code, snapshot?.permissions, localGameReadsEnabled())
    : Boolean(snapshot?.permissions.includes(code));
  const canVisit = (path: string) => {
    const code = accessPathPermission(path);
    if (code?.startsWith("settings.") && !can("settings.view")) return false;
    if (code === "settings.users.view" && !can("accounts.view")) return false;
    if (code === "settings.development.view" && (!snapshot?.development_clock_enabled || !can("development_clock.manage"))) return false;
    return code ? can(code) : false;
  };
  if (!snapshot && (!nativeGame || error)) return <div className="settings-loading h-[100dvh] place-content-center px-6" role="status"><p>{error || "读取中…"}</p>{error && <T2Button variant="outline" onClick={() => void refresh()}>重试</T2Button>}</div>;
  return <AccessContext.Provider value={{ snapshot, can, canVisit, refresh, nativeGame, cloudUnavailable }}>
    {children}
  </AccessContext.Provider>;
}

export function AccessRouteBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { canVisit, snapshot, refresh } = useAccess();
  if (canVisit(`${location.pathname}${location.search}`)) return children;
  const first = flattenMenus(snapshot?.menus ?? []).find((menu: AccessMenu) => !menu.path.includes("/:") && canVisit(menu.path));
  return <div className="settings-loading h-full place-content-center px-6"><p>暂无访问权限</p><div className="flex gap-3"><T2Button variant="outline" onClick={() => void refresh()}>重新读取</T2Button>{first && <T2Button asChild><Link to={first.path}>{first.name}</Link></T2Button>}<T2Button variant="ghost" onClick={() => void useAuthStore.getState().logout()}>退出登录</T2Button></div></div>;
}
