import { businessNow } from "~/lib/business-clock";
import { useCallback, useEffect, useState } from "react";

import type { ChatInputTypingState } from "~/lib/api";
import { useChatStore } from "~/stores";
import { createTypingSignalThrottle } from "./chatTypingSignalThrottle";

type UseChatTypingSignalsOptions = {
  roleId: number;
  chapterId?: number;
};

/**
 * 跨设备输入信号的页面级行为：
 * - 草稿非空时节流上报 typing，发送 / 清空 / 失焦 / 页面失活 / 切换作用域上报或清除；
 * - 输入信号带过期时间，到点自动撤下，且永远不写聊天记录。
 */
export function useChatStopTypingSignals({
  roleId,
  chapterId,
}: UseChatTypingSignalsOptions) {
  const publishTyping = useChatStore((state) => state.publishTyping);
  const expireInputTyping = useChatStore((state) => state.expireInputTyping);
  const clearInputTyping = useChatStore((state) => state.clearInputTyping);
  const [throttle] = useState(() => createTypingSignalThrottle());
  const inputTypingUntil = useChatStore((state) => {
    const prefix = `${Number(roleId)}:`;
    let earliest = 0;
    for (const [key, until] of Object.entries(state.inputTypingByScope)) {
      if (!key.startsWith(prefix)) continue;
      if (!earliest || until < earliest) earliest = until;
    }
    return earliest;
  });

  const publish = useCallback((state: ChatInputTypingState) => {
    if (!roleId) return;
    if (state === "typing" && !throttle.tryAcquire(Number(roleId), Date.now())) return;
    void publishTyping(roleId, chapterId, state);
  }, [roleId, chapterId, publishTyping, throttle]);

  // 过期即撤下：另一台设备的输入提示是短时信号。
  useEffect(() => {
    if (!inputTypingUntil) return;
    const delay = Math.max(0, inputTypingUntil * 1000 - businessNow()) + 50;
    const timer = window.setTimeout(() => expireInputTyping(Number(roleId)), delay);
    return () => window.clearTimeout(timer);
  }, [inputTypingUntil, roleId, expireInputTyping]);

  // 页面失活 / 离开：立即上报 idle 并撤下本地输入信号，不等 TTL。
  useEffect(() => {
    const deactivate = () => {
      publish("idle");
      clearInputTyping(Number(roleId));
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") deactivate();
    };
    window.addEventListener("pagehide", deactivate);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      window.removeEventListener("pagehide", deactivate);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [roleId, publish, clearInputTyping]);

  // 切换角色 / 章节或离开当前会话：旧作用域的输入信号立即失效，不让旧事件覆盖新任务。
  useEffect(() => () => {
    clearInputTyping(Number(roleId));
  }, [roleId, chapterId, clearInputTyping]);

  return {
    handleDraftChange: useCallback((value: string) => {
      publish(value.trim() ? "typing" : "idle");
    }, [publish]),
    handleComposerBlur: useCallback(() => publish("idle"), [publish]),
    handleSent: useCallback(() => publish("idle"), [publish]),
  };
}
