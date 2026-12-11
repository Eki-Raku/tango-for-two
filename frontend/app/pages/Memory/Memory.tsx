import { SceneReady } from "~/components/transition/SceneCut";
import "~/features/memory/MemoryGraph.css";
import { useLocatedMemory } from "~/features/memory/useLocatedMemory";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useId, useState } from "react";
import { useSearchParams } from "react-router";

import { MemoryGraphSkeleton } from "~/components/loading/T2PageSkeletons";
import { useDelayedBusy } from "~/components/loading/useDelayedBusy";
import { NoCompanionGuide } from "~/components/role/NoCompanionGuide";
import { T2Toast } from "~/components/ui/t2-toast";
import { EmptyState } from "~/components/illustrations/EmptyState";
import { MemoryGraphCanvas } from "~/features/memory/MemoryGraphCanvas";
import { MemoryHistoryPanel } from "~/features/memory/MemoryHistoryPanel";
import { T2Button } from "~/components/ui/t2-button";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useRosterRoleId } from "~/hooks/useRosterRoleId";
import type { MemoryAction } from "~/lib/api";
import { currentMemoryScopeKey } from "~/stores/memoryStore";
import {
  selectAuthUser,
  selectLongTerm,
  selectMemoryLoading,
  selectDashboard,
  selectShortTerm,
  useAuthStore,
  useMemoryStore,
  useChatStore,
} from "~/stores";

type MemoryPageTransition = {
  initial: false | { opacity: number };
  animate: { opacity: number };
  exit?: { opacity: number };
  transition: { duration: number };
};

export function getMemoryPageTransition(
  prefersReducedMotion: boolean,
  duration: number,
  includeExit = false,
): MemoryPageTransition {
  const transition = {
    initial: prefersReducedMotion ? false : { opacity: 0 },
    animate: { opacity: 1 },
    transition: { duration: prefersReducedMotion ? 0 : duration },
  } satisfies MemoryPageTransition;
  return includeExit
    ? { ...transition, exit: { opacity: prefersReducedMotion ? 1 : 0 } }
    : transition;
}

export default function MemoryPage() {
  const runtime = useAppConfig();
  const [params] = useSearchParams();
  const requestedRole = Number(params.get("role_id"));
  const config = { ...runtime, roleId: useRosterRoleId(requestedRole) };
  const located = useLocatedMemory(config.roleId, config.backendPath);
  const entryId = Number(params.get("memory_id") || params.get("entry"));
  const requestedMemoryId = Number.isSafeInteger(entryId) && entryId > 0 ? entryId : null;
  const user = useAuthStore(selectAuthUser);
  const displayTimezone = user?.display_timezone || user?.user_timezone || "Asia/Shanghai";
  const prefersReducedMotion = Boolean(useReducedMotion());

  const storedShortTerm = useMemoryStore(selectShortTerm);
  const storedLongTerm = useMemoryStore(selectLongTerm);
  const storedDashboard = useMemoryStore(selectDashboard);
  const loadedScopeKey = useMemoryStore((state) => state.loadedScopeKey);
  const requestedScopeKey = useMemoryStore((state) => state.requestedScopeKey);
  // 世界变化时立即重绘并隔离旧图谱，不等被动读取效果开始。
  useChatStore((state) => state.conversationScopeByRoleId[config.roleId || 0]?.lineageId);
  const scopeKey = config.roleId ? currentMemoryScopeKey(config.roleId) : null;
  const loadedCurrentScope = Boolean(scopeKey && loadedScopeKey === scopeKey);
  const requestedCurrentScope = Boolean(scopeKey && requestedScopeKey === scopeKey);
  const shortTerm = loadedCurrentScope ? storedShortTerm : [];
  const longTerm = loadedCurrentScope ? storedLongTerm : [];
  const dashboard = loadedCurrentScope ? storedDashboard : null;
  const readOnly = !dashboard || Boolean(dashboard.role_archived);
  const [view, setView] = useState<"current" | "history">("current");
  const effectiveView = dashboard?.shared ? "current" : view;
  const viewGroupName = useId();
  const loading = useMemoryStore(selectMemoryLoading);
  const waitingForMemory = Boolean(config.roleId) && (!config.remoteReady || loading || !requestedCurrentScope);
  const showMemorySkeleton = useDelayedBusy(waitingForMemory);
  const skeletonTransition = getMemoryPageTransition(prefersReducedMotion, 0.1, true);
  const contentTransition = getMemoryPageTransition(prefersReducedMotion, 0.15);
  const notice = useMemoryStore((state) => requestedCurrentScope ? state.notice : "");
  const error = useMemoryStore((state) => requestedCurrentScope ? state.error : null);
  const initialLoadFailed = requestedCurrentScope && !loadedCurrentScope && !loading;
  const {
    loadDashboard,
    invalidateCache,
    forgetMemory,
    updateMemory,
    loadMemoryProvenance,
    setMemoryAction,
    clearError,
    clearNotice,
  } = useMemoryStore();

  useEffect(() => {
    if (!config.remoteReady || !config.roleId) return;
    // 聊天可能已纠正记忆，进入页面时重读当前修订，避免展示旧缓存。
    invalidateCache();
    loadDashboard(config.roleId);
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ roleId?: number; kinds?: string[] }>).detail;
      if (detail?.roleId === config.roleId && detail.kinds?.includes("timeline")) {
        invalidateCache();
        void loadDashboard(config.roleId, true);
      }
    };
    window.addEventListener("t2-world-state-changed", refresh);
    return () => window.removeEventListener("t2-world-state-changed", refresh);
  }, [config.remoteReady, config.roleId, scopeKey, loadDashboard, invalidateCache]);

  useEffect(() => { setView("current"); }, [scopeKey]);
  useEffect(() => {
    if (located.record?.presentation && !dashboard?.shared) setView(located.record.presentation.view);
  }, [located.record, dashboard?.shared]);

  const handleForget = async (id: number) => {
    if (readOnly || !config.remoteReady || !config.roleId) return;
    await forgetMemory(id, config.roleId);
    located.refresh();
  };

  const handleUpdate = async (
    id: number,
    payload: { expected_revision_id?: string; summary?: string; content?: string; tags?: string[]; importance?: number },
  ) => {
    if (!config.remoteReady || !config.roleId) return;
    if (readOnly) return;
    await updateMemory(id, config.roleId, payload);
    located.refresh();
  };

  const handleLoadProvenance = async (id: number) => {
    if (!config.remoteReady || !config.roleId) {
      throw new Error("memory_provenance_requires_active_role");
    }
    return loadMemoryProvenance(id, config.roleId);
  };

  const handleSetMemoryAction = async (
    id: number,
    action: MemoryAction,
    enabled: boolean,
  ) => {
    if (!config.remoteReady || !config.roleId) return;
    if (readOnly) return;
    const updated = await setMemoryAction(id, config.roleId, action, enabled);
    if (view === "history") located.refresh();
    else if (updated) located.replaceRecord(updated);
    return updated;
  };

  return (
    <>
      <SceneReady state={!config.remoteReady ? "pending" : !config.roleId ? "empty" : error || located.error ? "error" : !loadedCurrentScope || located.loading ? "pending" : "ready"} />
      <T2Toast
        message={located.error || notice || (!initialLoadFailed ? error?.message : "") || ""}
        tone={located.error || error && (!notice || notice === error.message) ? "error" : "info"}
        onDismiss={() => {
          located.dismissError();
          clearNotice();
          clearError();
        }}
      />
      <div className="memory-page page-shell relative flex h-full min-h-0 w-full flex-col overflow-hidden">
        <h1 className="sr-only">记忆</h1>
        <div className="memory-floating-toolbar">
        {config.roleId ? (
          <div className="memory-scope-control">
            {dashboard?.shared ? (
              <div className="memory-scope-badge" role="status" aria-live="polite">
                <span>当前记忆</span>
                <code>
                  {loadedCurrentScope ? dashboard.memory_view?.current_count ?? shortTerm.length + longTerm.length : "—"}
                </code>
              </div>
            ) : (
              <fieldset className="memory-scope-switch">
                <legend className="sr-only">记忆查看范围</legend>
                {([
                  { value: "current", label: "当前记忆", count: loadedCurrentScope ? dashboard?.memory_view?.current_count ?? shortTerm.length + longTerm.length : "—" },
                  { value: "history", label: "历史记录", count: dashboard?.memory_view?.history_count },
                ] as const).map(({ value, label, count }) => (
                  <label key={value} className="t2-selection-radio memory-scope-choice" data-selected={effectiveView === value ? "true" : undefined}>
                    <input className="sr-only" type="radio" name={viewGroupName} value={value}
                      checked={effectiveView === value} onChange={() => setView(value)} />
                    <span>{label}{count != null ? `（${count}）` : ""}</span>
                  </label>
                ))}
              </fieldset>
            )}
            {effectiveView === "current" && dashboard?.memory_view?.has_more ? <p className="memory-scope-note text-xs text-muted-foreground">图谱显示最近 {shortTerm.length + longTerm.length} 条当前记忆。</p> : null}
          </div>
        ) : null}
        </div>
        <AnimatePresence
          mode={prefersReducedMotion ? "sync" : "wait"}
          initial={!prefersReducedMotion}
        >
          {located.loading || showMemorySkeleton ? (
            <motion.div
              key="memory-skeleton"
              className="flex min-h-0 flex-1 flex-col"
              initial={skeletonTransition.initial}
              animate={skeletonTransition.animate}
              exit={skeletonTransition.exit}
              transition={skeletonTransition.transition}
            >
              <MemoryGraphSkeleton />
            </motion.div>
          ) : (
            <motion.div
              key="memory-content"
              className="memory-view-content flex min-h-0 flex-1 flex-col" data-memory-view={effectiveView}
              initial={contentTransition.initial}
              animate={contentTransition.animate}
              transition={contentTransition.transition}
            >
              {!config.roleId ? (
                <NoCompanionGuide
                  eyebrow="记忆"
                  title="暂无记忆"
                  description="先去角色页选择一位角色，或创建一个新角色，再查看 TA 的记忆。"
                  returnTo="/memory"
                />
              ) : initialLoadFailed ? (
                <EmptyState type="empty-memory" title="记忆读取失败" className="min-h-[520px] flex-1">
                  <T2Button type="button" onClick={() => { invalidateCache(); void loadDashboard(config.roleId); }}>重试</T2Button>
                </EmptyState>
              ) : effectiveView === "history" ? (
                <MemoryHistoryPanel
                  key={scopeKey}
                  roleId={config.roleId}
                  readOnly={readOnly}
                  displayTimezone={displayTimezone}
                  onSetMemoryAction={handleSetMemoryAction}
                  locatedRecord={located.record}
                />
              ) : (
                <MemoryGraphCanvas
                  key={scopeKey}
                  shortTerm={located.record?.presentation?.view === "current" && !located.record.metadata?.continuity_hidden && !located.record.metadata?.user_marked_incorrect && located.record.memory_type === "short_term" && !shortTerm.some(item => item.id === located.record?.id) ? [...shortTerm, located.record] : shortTerm}
                  longTerm={located.record?.presentation?.view === "current" && !located.record.metadata?.continuity_hidden && !located.record.metadata?.user_marked_incorrect && located.record.memory_type === "long_term" && !longTerm.some(item => item.id === located.record?.id) ? [...longTerm, located.record] : longTerm}
                  loading={loading}
                  readOnly={readOnly}
                  requestedMemoryId={requestedMemoryId}
                  displayTimezone={displayTimezone}
                  onForget={handleForget}
                  onUpdate={handleUpdate}
                  onLoadProvenance={handleLoadProvenance}
                  onSetMemoryAction={handleSetMemoryAction}
                />
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}
