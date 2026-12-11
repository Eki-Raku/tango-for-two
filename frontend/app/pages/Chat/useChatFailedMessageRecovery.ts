/**
 * useChatFailedMessageRecovery —— 失败消息恢复收口 hook。
 *
 * 职责：
 * - 解析 URL 中的失败消息恢复意图（recoveryIntent）；
 * - 按当前角色/历史加载状态决定激活角色、刷新历史或打开既有失败对话框；
 * - 维护恢复刷新态（recoveryRefresh）与恢复幂等护栏 ref。
 *
 * 边界：
 * - 只持有恢复流程相关的本地状态（recoveryRefresh 与三个护栏 ref）；
 * - 共享的 messages / 加载态由主模块 Chat.tsx 提供（参数传入）；
 * - 不负责发送、已读游标、关系聚合等其它职责。
 *
 * 依赖方向：
 * - 依赖 leaf 工具 failedMessageRecovery / historyHydration 与 chatStore 动作；
 * - 被主模块 Chat.tsx 调用，反向引用主模块类型时用 import type。
 *
 * 自 Chat.tsx 顺序保真迁出：失败消息恢复 effect（原 272-362 行）。
 */
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import type { Location, NavigateFunction } from "react-router";
import { useChatStore } from "~/stores";
import type { Message } from "~/stores/chat/chatStoreTypes";
import { loadFreshHistoryUntilCurrent } from "./historyHydration";
import { resolveFailedMessageRecovery, type FailedMessageNotice } from "./failedMessageRecovery";

/** 失败消息恢复意图（parseFailedMessageRecovery 的返回值）。 */
type RecoveryIntent = { roleId: number; messageId: number } | null;

/** useChatFailedMessageRecovery 的参数：主模块持有的共享状态与回调。 */
type UseChatFailedMessageRecoveryArgs = {
  location: Location;
  recoveryIntent: RecoveryIntent;
  config: { roleId: number; remoteReady: boolean; backendPath: string };
  navigate: NavigateFunction;
  activateRole: (roleId: number, backendPath?: string) => Promise<void>;
  isBooting: boolean;
  isRefreshing: boolean;
  loadedRoleId: number | null;
  messages: Message[];
  conversationChapterId: number | undefined;
  setPendingFailedMessage: Dispatch<SetStateAction<FailedMessageNotice | null>>;
};

/**
 * 运行失败消息恢复流程；不返回任何值，恢复态由本 hook 内部持有。
 */
export function useChatFailedMessageRecovery(args: UseChatFailedMessageRecoveryArgs) {
  const {
    location,
    recoveryIntent,
    config,
    navigate,
    activateRole,
    isBooting,
    isRefreshing,
    loadedRoleId,
    messages,
    conversationChapterId,
    setPendingFailedMessage,
  } = args;

  const loadHistory = useChatStore((state) => state.loadHistory);

  const [recoveryRefresh, setRecoveryRefresh] = useState<{
    key: string;
    state: "loading" | "done";
  } | null>(null);
  const handledRecoveryRef = useRef("");
  const activatingRecoveryRef = useRef("");
  const recoveryRefreshInFlightRef = useRef(new Set<string>());

  useEffect(() => {
    const recoveryKey = location.search;
    if (!recoveryIntent) {
      handledRecoveryRef.current = "";
      activatingRecoveryRef.current = "";
      setRecoveryRefresh(null);
      return;
    }
    if (!config.remoteReady || handledRecoveryRef.current === recoveryKey) return;

    // The normal history-hydration effect runs earlier in this commit and
    // updates Zustand synchronously. Read the live store here so this recovery
    // effect cannot launch a competing request from its stale render snapshot.
    const liveRecoveryHistory = useChatStore.getState();
    const decision = resolveFailedMessageRecovery({
      intent: recoveryIntent,
      currentRoleId: config.roleId,
      loadedRoleId: liveRecoveryHistory.loadedRoleId,
      historyPending: liveRecoveryHistory.isBooting || liveRecoveryHistory.refreshing || (
        recoveryRefresh?.key === recoveryKey
        && recoveryRefresh.state === "loading"
      ),
      historyRefreshed: (
        recoveryRefresh?.key === recoveryKey
        && recoveryRefresh.state === "done"
      ),
      messages: liveRecoveryHistory.messages,
    });
    if (decision.kind === "activate") {
      if (activatingRecoveryRef.current === recoveryKey) return;
      activatingRecoveryRef.current = recoveryKey;
      void activateRole(decision.roleId, config.backendPath)
        .catch(() => {
          handledRecoveryRef.current = recoveryKey;
        })
        .finally(() => {
          if (activatingRecoveryRef.current === recoveryKey) {
            activatingRecoveryRef.current = "";
          }
        });
      return;
    }
    if (decision.kind === "refresh") {
      if (recoveryRefreshInFlightRef.current.has(recoveryKey)) return;
      recoveryRefreshInFlightRef.current.add(recoveryKey);
      setRecoveryRefresh({ key: recoveryKey, state: "loading" });
      void loadFreshHistoryUntilCurrent({
        load: () => loadHistory(decision.roleId, undefined, conversationChapterId),
        isCurrent: () => handledRecoveryRef.current !== recoveryKey,
      })
        .then((result) => {
          if (result.status !== "fresh_success") {
            handledRecoveryRef.current = recoveryKey;
          }
        })
        .finally(() => {
          recoveryRefreshInFlightRef.current.delete(recoveryKey);
          setRecoveryRefresh((current) => (
            current?.key === recoveryKey
              ? { key: recoveryKey, state: "done" }
              : current
          ));
        });
      return;
    }
    if (decision.kind === "open") {
      handledRecoveryRef.current = recoveryKey;
      setPendingFailedMessage(decision.message);
      navigate(location.pathname, { replace: true });
      return;
    }
    if (decision.kind === "ignore") {
      handledRecoveryRef.current = recoveryKey;
    }
  }, [
    activateRole,
    config.backendPath,
    config.remoteReady,
    config.roleId,
    conversationChapterId,
    isBooting,
    isRefreshing,
    loadedRoleId,
    location.pathname,
    location.search,
    loadHistory,
    messages,
    navigate,
    recoveryRefresh,
    recoveryIntent,
    setPendingFailedMessage,
  ]);
}
