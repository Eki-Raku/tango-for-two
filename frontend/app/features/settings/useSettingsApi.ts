import { subscribeVisibleResume } from "~/lib/visible-resume";
import { createContext, createElement, type ReactNode, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { SaveStateContext } from "~/components/ui/t2-save-actions";
import { request } from "~/lib/api/core";
import { isPersonalSettingsPath, localPersonalSettingsEnabled, requestLocalPersonalSettings } from "./localPersonalSettings";
import { errorUserMessage } from "~/lib/api-error";
import { useAuthStore } from "~/stores/authStore";
import { createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import type { T2NoticeTone } from "~/hooks/useT2Notice";

import { invalidateSettings, readSettings, settingsDependencies, settingsWriteDomain, subscribeSettings, SETTINGS_CHANGED } from "./settingsResources";

const Visibility = createContext(true);
export const useSettingsVisible = () => useContext(Visibility);
export function SettingsVisibility({ visible, children }: { visible: boolean; children: ReactNode }) {
  const parent = useSettingsVisible();
  return createElement(Visibility.Provider, { value: parent && visible }, children);
}

export type SettingsNotice = (message: string, tone?: T2NoticeTone) => void;
export type SettingsApi = ReturnType<typeof useSettingsApi>;

export function useSettingsPending(pending: boolean) {
  const report = useContext(SaveStateContext);
  const id = useId();
  useEffect(() => { report?.(id, pending); return () => report?.(id, false); }, [report, id, pending]);
}

export function useSettingsApi(backendPath: string, onNotice: SettingsNotice) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const accountId = useAuthStore(state => state.user?.user_id);
  const scope = createAccountSessionKey({ backendPath, accountId, sessionId });
  const lifecycle = useRef<AbortController | null>(null);
  const notice = useRef(onNotice); notice.current = onNotice;
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  useSettingsPending(busy);
  // 子页面在 passive effect 中读取；先建立本轮生命周期，避免重挂时借用已取消的信号。
  useLayoutEffect(() => { const controller = new AbortController(); lifecycle.current = controller; return () => controller.abort(); }, [scope]);
  const call = useCallback(<T,>(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: unknown, signal?: AbortSignal) => {
    const lifetime = lifecycle.current?.signal;
    const requestSignal = signal && lifetime ? AbortSignal.any([signal, lifetime]) : signal ?? lifetime;
    const pending = localPersonalSettingsEnabled() && isPersonalSettingsPath(path)
      ? requestLocalPersonalSettings<T>({ path, method, body, backendPath, accountId, sessionId, signal: requestSignal })
      : request<T>(path, { backendPath, expectedSessionId: sessionId, method, body, signal: requestSignal });
    return pending.then(result => {
        requestSignal?.throwIfAborted();
        const domain = method !== "GET" ? settingsWriteDomain(path) : null;
        if (domain) {
          invalidateSettings(scope, domain);
          window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED, { detail: { scope, domain } }));
        }
        return result;
      });
  }, [backendPath, accountId, sessionId, scope]);
  const read = useCallback(<T,>(path: string, signal: AbortSignal) =>
    localPersonalSettingsEnabled() && isPersonalSettingsPath(path)
      ? requestLocalPersonalSettings<T>({ path, method: "GET", backendPath, accountId, sessionId, signal })
      : request<T>(path, { backendPath, expectedSessionId: sessionId, signal }),
  [backendPath, accountId, sessionId]);
  const change = useCallback(async (action: () => Promise<void>, message = "已保存") => {
    if (working.current || lifecycle.current?.signal.aborted) return false;
    const lifetime = lifecycle.current;
    working.current = true; setBusy(true);
    try { await action(); if (lifetime !== lifecycle.current || lifetime?.signal.aborted) return false; if (message) notice.current(message); return true; }
    catch (error) { if (lifetime === lifecycle.current && !lifetime?.signal.aborted) notice.current(errorUserMessage(error), "error"); return false; }
    finally { working.current = false; if (lifetime === lifecycle.current && !lifetime?.signal.aborted) setBusy(false); }
  }, []);
  const notify = useCallback<SettingsNotice>((message, tone) => notice.current(message, tone), []);
  return { call, change, busy, notify, scope, read };
}

export function useSettingsResource<T>(api: SettingsApi, path: string | null, enabled = true) {
  const { call, read, notify, scope } = api;
  const visible = useSettingsVisible() && enabled;
  const identity = JSON.stringify([scope, path]);
  const [loadedIdentity, setLoadedIdentity] = useState("");
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(Boolean(path));
  const [stale, setStale] = useState(true);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const active = useRef(false);
  active.current = visible;
  const reload = useCallback(() => { setStale(true); setRevision(v => v + 1); }, []);
  useEffect(() => {
    generation.current++; setData(null); setError(""); setStale(true);
  }, [call, path]);
  useEffect(() => {
    if (!path) return;
    return subscribeSettings(scope, settingsDependencies(path), () => {
      generation.current++; setStale(true);
      if (active.current) setRevision(v => v + 1);
    });
  }, [scope, path]);
  useEffect(() => subscribeVisibleResume(() => { if (active.current) reload(); }), [reload]);
  useEffect(() => {
    if (!path || !visible || document.visibilityState === "hidden") { setLoading(false); return; }
    let cancelled = false;
    const current = ++generation.current;
    setLoading(true); setError(""); setStale(true);
    const lease = readSettings(scope, path, signal => read<T>(path, signal));
    void lease.promise
      .then(result => { if (!cancelled && active.current && generation.current === current) { setData(result); setLoadedIdentity(identity); setStale(false); } })
      .catch(e => { if (!cancelled && active.current && generation.current === current && e?.name !== "AbortError") { const message = errorUserMessage(e); setError(message); notify(message, "error"); } })
      .finally(() => { if (!cancelled && active.current && generation.current === current) setLoading(false); });
    return () => { cancelled = true; lease.release(); };
  }, [read, notify, scope, path, identity, revision, visible]);
  const currentData = loadedIdentity === identity ? data : null;
  return { data: currentData, error, loading, stale, verified: Boolean(path && currentData && !stale && !loading && !error), reload, setData };
}
