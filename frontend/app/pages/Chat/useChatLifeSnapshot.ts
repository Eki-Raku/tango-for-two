import { subscribeVisibleResume } from "~/lib/visible-resume";
import { useCallback, useEffect, useRef, useState } from "react";
import { characterApi, chatApi, type CompanionLifeSnapshot } from "~/lib/api";
import { businessNow } from "~/lib/business-clock";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { useChatStore } from "~/stores/chatStore";
import { readWithinDeadline, READ_TIMEOUT_MS, type BoundedRead } from "~/lib/read-within-deadline";

type Options = { accountId: string; backendPath: string; roleId: number; remoteReady: boolean };
type SnapshotRead = { scope: string; snapshot: CompanionLifeSnapshot | null; status: "loading" | "ready" | "failed"; presenceVersion: number };
export const LIFE_SNAPSHOT_READ_TIMEOUT_MS = READ_TIMEOUT_MS;

export function lifeSnapshotDeadline(snapshot: CompanionLifeSnapshot | null): number | null {
  const value = snapshot?.current_activity_until;
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

/** 统一页头与生活卡读取；活动结束只刷新一次，保留原一分钟状态周期。 */
export function useChatLifeSnapshot(options: Options) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const scope = JSON.stringify([options.accountId, sessionId, options.backendPath, options.roleId]);
  const captureOwner = useUiRequestOwner(options.roleId, options.backendPath, options.remoteReady);
  const presenceVersion = useChatStore(state => state.loadedRoleId === options.roleId && state.rolePresence.source === "status_api"
    ? state.rolePresence.updatedAt : 0);
  const [read, setRead] = useState<SnapshotRead | null>(null);
  const [clock, setClock] = useState(businessNow);
  const pending = useRef<(BoundedRead & { scope: string; again: boolean }) | null>(null);
  const attempted = useRef(new Set<string>());
  const headerPending = useRef<(BoundedRead & { scope: string; again: boolean }) | null>(null);
  const refresh = useCallback(async () => {
    if (!options.remoteReady || !options.roleId) return;
    if (pending.current?.scope === scope) { pending.current.again = true; return; }
    pending.current?.controller.abort();
    const request = { scope, controller: new AbortController(), timedOut: false, again: false };
    pending.current = request;
    const isCurrent = captureOwner();
    const header = useChatStore.getState();
    const version = header.loadedRoleId === options.roleId && header.rolePresence.source === "status_api"
      ? header.rolePresence.updatedAt : 0;
    setRead(old => ({ scope, snapshot: old?.scope === scope ? old.snapshot : null, status: "loading", presenceVersion: version }));
    try {
      const snapshot = await readWithinDeadline(request, () => characterApi.lifeSnapshot(options.roleId, options.backendPath,
        { signal: request.controller.signal, expectedSessionId: sessionId }));
      if (request.controller.signal.aborted || !isCurrent() || pending.current !== request || request.again) return;
      setRead({ scope, snapshot, status: "ready", presenceVersion: version });
    } catch {
      if ((request.controller.signal.aborted && !request.timedOut) || !isCurrent() || pending.current !== request || request.again) return;
      setRead(old => old?.scope === scope ? { ...old, status: "failed" } : null);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        if (request.again && (request.timedOut || !request.controller.signal.aborted) && isCurrent()) void refresh();
      }
    }
  }, [scope, options.remoteReady, options.roleId, options.backendPath, captureOwner, sessionId]);

  // 页头与生活卡共用一条状态读取队列；新触发使在途旧响应失效。
  const refreshBoth = useCallback(async () => {
    if (!options.remoteReady || !options.roleId) return;
    pending.current?.controller.abort(); pending.current = null;
    setRead(old => ({ scope, snapshot: old?.scope === scope ? old.snapshot : null,
      status: "loading", presenceVersion: old?.scope === scope ? old.presenceVersion : 0 }));
    if (headerPending.current?.scope === scope) { headerPending.current.again = true; return; }
    headerPending.current?.controller.abort();
    const ticket = { scope, controller: new AbortController(), timedOut: false, again: false };
    headerPending.current = ticket;
    const isCurrent = captureOwner();
    try {
      const presence = await readWithinDeadline(ticket, () => chatApi.fetchRolePresenceStatus(options.roleId, options.backendPath,
        { signal: ticket.controller.signal, expectedSessionId: sessionId }));
      if (ticket.controller.signal.aborted || !isCurrent() || headerPending.current !== ticket || ticket.again) return;
      const matches = presence?.role_id == null || Number(presence.role_id) === options.roleId;
      useChatStore.getState().applyRolePresenceStatus(matches ? presence : null);
      void refresh();
    } catch {
      if ((ticket.controller.signal.aborted && !ticket.timedOut) || !isCurrent() || headerPending.current !== ticket || ticket.again) return;
      useChatStore.getState().applyRolePresenceStatus(null);
      void refresh();
    } finally {
      if (headerPending.current === ticket) {
        headerPending.current = null;
        if (ticket.again && (ticket.timedOut || !ticket.controller.signal.aborted) && isCurrent()) void refreshBoth();
      }
    }
  }, [options.remoteReady, options.roleId, options.backendPath, scope, captureOwner, refresh, sessionId]);

  const loadedRoleId = useChatStore(state => state.loadedRoleId);
  useEffect(() => { void refreshBoth(); }, [refreshBoth, loadedRoleId]);
  useEffect(() => {
    attempted.current.clear();
    return () => {
      pending.current?.controller.abort(); pending.current = null;
      headerPending.current?.controller.abort(); headerPending.current = null;
    };
  }, [scope, options.remoteReady]);
  useEffect(() => {
    if (!options.remoteReady) return;
    const clockChanged = () => setClock(businessNow());
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ roleId: number }>).detail?.roleId === options.roleId) void refreshBoth();
    };
    const poll = window.setInterval(() => { if (document.visibilityState !== "hidden") void refreshBoth(); }, 60_000);
    window.addEventListener("t2-business-clock", clockChanged);
    window.addEventListener("t2-world-state-changed", changed);
    const unsubscribeResume = subscribeVisibleResume(() => { void refreshBoth(); });
    return () => {
      window.clearInterval(poll);
      window.removeEventListener("t2-business-clock", clockChanged);
      window.removeEventListener("t2-world-state-changed", changed);
      unsubscribeResume();
    };
  }, [options.remoteReady, options.roleId, refreshBoth]);

  const scopedRead = read?.scope === scope && options.remoteReady ? read : null;
  const snapshot = scopedRead?.snapshot ?? null;
  const deadline = lifeSnapshotDeadline(snapshot);
  useEffect(() => {
    if (deadline === null) return;
    const key = `${scope}:${deadline}`;
    const expire = () => {
      if (businessNow() < deadline) { setClock(businessNow()); return; }
      if (attempted.current.has(key)) return;
      attempted.current.add(key);
      setClock(businessNow());
      void refreshBoth();
    };
    const delay = deadline - businessNow();
    if (delay <= 0) { expire(); return; }
    const timer = window.setTimeout(expire, Math.min(delay, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [deadline, scope, refreshBoth, clock]);
  const expired = deadline !== null && businessNow() >= deadline;
  const status = !scopedRead || scopedRead.status === "loading" ? "updating"
    : scopedRead.status === "failed" || expired ? "historical"
      : presenceVersion > 0 && scopedRead.presenceVersion !== presenceVersion ? "updating" : "current";
  return { lifeSnapshot: snapshot, lifeSnapshotStatus: status };
}
