/**
 * React hook for managing a workshop task lifecycle.
 *
 * Composes:
 *   - useWorkshopTaskReducer (pure state machine)
 *   - taskPolling (pure async wrappers + dispatch)
 *
 * The hook itself owns two side-effect concerns:
 *   1. The polling timer: schedule next poll using pollDelayMs(state).
 *   2. Page visibility: pause polling while the tab is hidden (saves
 *      backend rate-limit budget — user can't see progress anyway).
 * Durable tasks are not cancelled on unmount: the scoped draft retains their
 * id and intent, so refresh and normal navigation can resume polling.
 *
 * Usage:
 *   const task = useWorkshopTask(workshopApi);
 *   await task.startProfile({ name, sourceWork, immersion });
 *   // ... overlay reads task.state, task.envelope, task.progressPct
 *   await task.cancel();    // user clicked cancel
 *   await task.skipSearch(); // user clicked skip-search
 *
 * The hook never throws — failures surface as task.state==='failed' with
 * task.envelope.error.error_message populated.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import type { StartMemoryInput, StartProfileInput } from "../types";
import {
  pollOnce,
  resumeTask,
  sendCancel,
  sendSkipSearch,
  startMemory as startMemoryAction,
  startProfile as startProfileAction,
  type TaskApi,
  type CancelOutcome,
} from "../taskPolling";
import {
  computeProgress,
  effectiveTaskState,
  initialTaskState,
  isCancelEnabled,
  isSkipSearchEnabled,
  isSkipSearchVisible,
  isTerminal,
  pollDelayMs,
  shouldPoll,
  workshopTaskReducer,
} from "../useWorkshopTaskReducer";

export type UseWorkshopTaskOptions = {
  onPermanentError?: (taskId: string, message: string) => void;
  scopeKey?: string;
};

type CancelReceipt = { taskId: string; status: CancelOutcome["status"] | "pending"; message: string };
const CANCEL_RECEIPT_MESSAGES = {
  pending: "已停止等待，后台取消尚待确认。已有内容已保留。",
  accepted: "已停止等待，已请求后台取消。可在任务中心查看处理状态。",
  cancelled: "已停止等待，任务已取消。已有内容已保留。",
  finished: "已停止等待，任务已结束。迟到结果不会写入当前草稿。",
  unconfirmed: "已停止等待，后台取消未确认。可前往任务中心查看或重试取消。",
};

export function useWorkshopTask(api: TaskApi, options?: UseWorkshopTaskOptions) {
  const [state, dispatch] = useReducer(workshopTaskReducer, initialTaskState);
  const [cancelReceipt, setCancelReceipt] = useState<CancelReceipt | null>(null);
  const cancelReceiptEpoch = useRef(0);
  const scopeKey = options?.scopeKey;
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const dismissCancelReceipt = useCallback(() => {
    cancelReceiptEpoch.current += 1;
    setCancelReceipt(null);
  }, []);
  useEffect(dismissCancelReceipt, [scopeKey, dismissCancelReceipt]);

  // Keep latest state in a ref so the timer callback (set up once) can
  // read fresh values without re-binding. The alternative — recreating
  // the timer every render — fights React's scheduling.
  const stateRef = useRef(state);
  stateRef.current = state;
  const ticketRef = useRef(0);

  // Track in-flight poll so unmount doesn't dispatch into a dead reducer.
  // React 18 strict-mode runs effects twice in dev; this guard makes the
  // double-mount harmless.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      ticketRef.current += 1;
      cancelReceiptEpoch.current += 1;
    };
  }, []);

  // Visibility flag drives whether the timer fires another poll. We don't
  // tear down the timer on hidden — just skip the actual fetch — so the
  // user can flip back and see fresh data within one tick of the next
  // visibility change.
  const visibleRef = useRef(
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      visibleRef.current = document.visibilityState === "visible";
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Guarded dispatch — drop dispatches after unmount.
  const safeDispatch = useCallback((action: Parameters<typeof dispatch>[0]) => {
    if (aliveRef.current) dispatch(action);
  }, []);

  // ---------- Polling loop ----------
  //
  // One timer at a time. Each tick:
  //   1. Read stateRef.current (avoid stale closure).
  //   2. If shouldPoll === false: stop (terminal or no task).
  //   3. If document hidden: skip fetch, reschedule.
  //   4. Else: pollOnce; on permanent error, stop.
  //   5. Reschedule with pollDelayMs(latest state).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      const current = stateRef.current;
      if (!shouldPoll(current)) return;
      if (!visibleRef.current) {
        timer = setTimeout(tick, 1000); // recheck visibility every 1s
        return;
      }
      const taskId = current.taskId;
      if (!taskId) return;
      const currentTicket = current.ticket;
      const pollDispatch = (action: Parameters<typeof dispatch>[0]) => {
        if (cancelled) return;
        if (stateRef.current.taskId !== taskId) return;
        if (stateRef.current.ticket !== currentTicket) return;
        safeDispatch(action);
      };
      const outcome = await pollOnce(api, taskId, pollDispatch, currentTicket);
      if (cancelled) return;
      if (stateRef.current.taskId !== taskId || stateRef.current.ticket !== currentTicket) return;
      if (outcome.authorizationError) return;
      if (outcome.permanentError) {
        safeDispatch({ type: "RESET", ticket: currentTicket });
        options?.onPermanentError?.(taskId, outcome.error ?? "任务不存在或已过期，请重新开始");
        return;
      }
      timer = setTimeout(tick, pollDelayMs(stateRef.current));
    };

    // Re-arm timer whenever taskId becomes non-null or transitions away from
    // terminal back to running (start-after-failure scenario).
    if (state.taskId && shouldPoll(state)) {
      timer = setTimeout(tick, pollDelayMs(state));
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // Intentionally narrow the deps: only restart the loop when taskId
    // changes (new task or RESET). Other state changes are read via the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.taskId, state.ticket, state.isResuming, api, safeDispatch]);

  // ---------- Actions ----------

  const start = useCallback(async (
    request: (ticket: number) => Promise<{ taskId: string | null; error: string | null }>,
    cancelIfStale: boolean,
  ) => {
    dismissCancelReceipt();
    const ticket = ++ticketRef.current;
    const result = await request(ticket);
    if (!aliveRef.current || ticketRef.current !== ticket) {
      if (cancelIfStale && result.taskId) void api.cancelTask(result.taskId).catch(() => {});
      return { taskId: null, error: "stale" };
    }
    return result;
  }, [api, dismissCancelReceipt]);

  const startProfile = useCallback((input: StartProfileInput) =>
    start(ticket => startProfileAction(api, input, safeDispatch, ticket), Boolean(input.regenerateField)),
  [api, safeDispatch, start]);

  const startMemory = useCallback((input: StartMemoryInput) =>
    start(ticket => startMemoryAction(api, input, safeDispatch, ticket), Boolean(input.single)),
  [api, safeDispatch, start]);

  const resume = useCallback(
    async (taskId: string, kind: "profile" | "memory") => {
      dismissCancelReceipt();
      const ticket = ++ticketRef.current;
      const result = await resumeTask(api, taskId, kind, safeDispatch, ticket);
      if (!aliveRef.current || ticketRef.current !== ticket) {
        return { restored: false, permanentError: false, error: "stale" };
      }
      return result;
    },
    [api, safeDispatch, dismissCancelReceipt],
  );

  const cancel = useCallback(async () => {
    const current = stateRef.current;
    if (!current.taskId || !isCancelEnabled(current)) return null;
    const epoch = ++cancelReceiptEpoch.current;
    const taskId = current.taskId;
    setCancelReceipt({ taskId, status: "pending", message: CANCEL_RECEIPT_MESSAGES.pending });
    const outcome = await sendCancel(api, taskId, safeDispatch);
    if (!aliveRef.current || cancelReceiptEpoch.current !== epoch || currentScope.current !== scopeKey) return null;
    setCancelReceipt({ taskId, status: outcome.status, message: CANCEL_RECEIPT_MESSAGES[outcome.status] });
    return outcome;
  }, [api, safeDispatch, scopeKey]);

  const skipSearch = useCallback(async () => {
    const current = stateRef.current;
    if (!current.taskId || !isSkipSearchEnabled(current)) return null;
    const skipEpoch = cancelReceiptEpoch.current;
    const error = await sendSkipSearch(api, current.taskId, safeDispatch);
    if (!aliveRef.current || ticketRef.current !== current.ticket || currentScope.current !== scopeKey
      || stateRef.current.taskId !== current.taskId || isTerminal(stateRef.current.envelope?.state)
      || stateRef.current.localCancelRequested || cancelReceiptEpoch.current !== skipEpoch) return null;
    if (error) safeDispatch({ type: "SKIP_SEARCH_FAILED", taskId: current.taskId, ticket: current.ticket });
    return error;
  }, [api, safeDispatch, scopeKey]);

  const reset = useCallback((options?: { preserveCancelReceipt?: boolean }) => {
    if (!options?.preserveCancelReceipt) dismissCancelReceipt();
    const nextTicket = ++ticketRef.current;
    safeDispatch({ type: "RESET", ticket: nextTicket });
  }, [safeDispatch, dismissCancelReceipt]);

  return {
    // Raw state (rare consumer needs)
    state,
    // Lifecycle / ownership flags
    isStarting: state.isStarting,
    isResuming: state.isResuming,
    cancelReceipt,
    dismissCancelReceipt,
    ticket: state.ticket,
    // Derived view-model — the overlay reads these
    effectiveState: effectiveTaskState(state),
    envelope: state.envelope,
    progressPct: computeProgress(state),
    cancelEnabled: isCancelEnabled(state),
    skipSearchVisible: isSkipSearchVisible(state),
    skipSearchEnabled: isSkipSearchEnabled(state),
    isTerminal: isTerminal(state.envelope?.state ?? null),
    // Actions
    startProfile,
    startMemory,
    resume,
    cancel,
    skipSearch,
    reset,
  };
}

export type UseWorkshopTaskReturn = ReturnType<typeof useWorkshopTask>;
