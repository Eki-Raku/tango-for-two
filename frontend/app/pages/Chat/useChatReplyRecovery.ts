import { useEffect } from "react";
import { useChatStore } from "~/stores";

const MISSED_TERMINAL_RECONCILE_MS = 15 * 1000;

/** 用持久事实补回遗漏的实时终态，未知任务保留身份和停止入口。 */
export function useChatReplyRecovery({
  isAwaitingHumanizedReply, pendingReplyJobIds, roleId, conversationChapterId,
  reconcileHistory, resolveStuckAwaiting,
}: {
  isAwaitingHumanizedReply: boolean; pendingReplyJobIds: number[]; roleId: number;
  conversationChapterId?: number;
  reconcileHistory: (roleId: number, chapterId?: number) => Promise<void>;
  resolveStuckAwaiting: () => void;
}) {
  // SSE is the fast path, while persisted history remains the authority.
  // Reconcile at a low cadence during a long wait: a terminal event may land
  // immediately after one pull, especially when a worker retries a timeline
  // lease. Stop as soon as the waiting state resolves.
  useEffect(() => {
    if (!isAwaitingHumanizedReply || !roleId) return;
    let running = false;
    let cancelled = false;
    const timer = setInterval(() => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      void reconcileHistory(roleId, conversationChapterId)
        .then(() => { if (!cancelled) return useChatStore.getState().hydrateActiveReply(roleId, conversationChapterId); })
        .finally(() => { running = false; });
    }, MISSED_TERMINAL_RECONCILE_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [
    isAwaitingHumanizedReply,
    pendingReplyJobIds,
    roleId,
    conversationChapterId,
    reconcileHistory,
  ]);

  // 看门狗兜底：等待态持续超过阈值仍无任何分段 / 失败终态（如后端整体崩溃、
  // SSE 全程未连上）时，补拉持久事实并提示延迟，保留停止入口和未知结果身份。
  useEffect(() => {
    if (!isAwaitingHumanizedReply || !roleId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void reconcileHistory(roleId, conversationChapterId).finally(() => {
        if (!cancelled) resolveStuckAwaiting();
      });
    }, 6 * 60 * 1000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [isAwaitingHumanizedReply, pendingReplyJobIds, roleId, conversationChapterId, reconcileHistory, resolveStuckAwaiting]);

}
