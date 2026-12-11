import { useState } from "react";
import { proactiveApi, type ProactiveFeedbackAction } from "~/lib/api";
import type { PendingProactiveFeedback, ProactiveFeedbackState } from "~/components/chat/proactiveFeedbackMeta";

export function useChatProactiveFeedback(backendPath: string) {
  const [pendingProactiveFeedback, setPendingProactiveFeedback] = useState<PendingProactiveFeedback | null>(null);
  const [proactiveFeedbackState, setProactiveFeedbackState] = useState<ProactiveFeedbackState>({ kind: "idle" });

  const handleProactiveFeedback = async (action: ProactiveFeedbackAction) => {
    if (
      !pendingProactiveFeedback
      || !pendingProactiveFeedback.capabilities[action]
      || proactiveFeedbackState.kind === "submitting"
    ) return;
    setProactiveFeedbackState({ kind: "submitting", action, message: "正在保存你的选择" });
    try {
      const response = await proactiveApi.submitFeedback({
        role_id: pendingProactiveFeedback.roleId,
        proactive_event_id: pendingProactiveFeedback.proactiveEventId,
        chapter_id: pendingProactiveFeedback.chapterId,
        action,
      }, backendPath);
      if (response.status !== "applied") {
        setProactiveFeedbackState({ kind: "error", action, message: "暂时没有保存成功，请稍后再试" });
        return;
      }
      setProactiveFeedbackState({ kind: "success", action, message: "已记住你的选择" });
    } catch {
      setProactiveFeedbackState({ kind: "error", action, message: "暂时没有保存成功，请稍后再试" });
    }
  };

  return {
    pendingProactiveFeedback,
    setPendingProactiveFeedback,
    proactiveFeedbackState,
    setProactiveFeedbackState,
    handleProactiveFeedback,
  };
}
