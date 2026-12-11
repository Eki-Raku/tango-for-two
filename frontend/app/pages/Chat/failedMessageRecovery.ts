import type { Message } from "~/stores/chatStore";


export type FailedMessageRecoveryIntent = {
  roleId: number;
  messageId: number;
};

/**
 * 失败消息处理提示：`replyFailed` 为真表示消息已经送达、只是回复生成失败，
 * 此时操作语义是重试这次回复，而不是重新发送用户消息。
 */
export type FailedMessageNotice = {
  id: string;
  content: string;
  replyFailed: boolean;
  errorCode?: string;
  deliveryUnknown?: boolean;
  canConfirmSend?: boolean;
};

/** 只按固定原因解释已送达后的失败；未知原因不显示服务端自由文本。 */
export function failedMessageNoticeText(message: FailedMessageNotice | null): {
  title: string;
  description: string;
} {
  if (message?.deliveryUnknown) return {
    title: "暂时无法确认送达",
    description: message.canConfirmSend ? "确认发送会沿用原消息编号。若消息已经收到，将显示已有记录。" : "刷新聊天记录以确认消息是否已收到。",
  };
  if (!message?.replyFailed) return {
    title: "这条消息没有发送成功",
    description: "请检查网络后重试。",
  };
  if (message.errorCode === "LOCAL_REPLY_UNCERTAIN") return {
    title: "上次回复结果无法确认",
    description: "你的消息已保存。重新生成会发起一次新调用，可能产生新的用量。",
  };
  if (message.errorCode === "SHARED_REPLY_FAILED") return {
    title: "这次没有生成回复",
    description: "你的消息已保存。重试会沿用这条消息，并可能产生新的用量。",
  };
  if (message.errorCode === "LLM-2006") return {
    title: "上次回复因额度不足暂停",
    description: "你的消息已经送达。额度恢复后可重试。",
  };
  const reasons: Record<string, string> = {
    "LLM-3001": "等待超时，请稍后重试。",
    "LLM-3002": "服务繁忙，请稍后重试。",
    "LLM-3003": "服务连接异常，请稍后重试。",
    "LLM-3005": "服务暂时不可用，请稍后重试。",
    "LLM-3006": "未能收到完整回复，请稍后重试。",
    "LLM-3009": "服务连接异常，请稍后重试。",
  };
  const reason = Object.hasOwn(reasons, message.errorCode || "")
    ? reasons[message.errorCode!] : "回复未能完成，请稍后重试。";
  return {
    title: message.errorCode === "LLM-3001" ? "这次回复等待超时" : "暂时未收到回复",
    description: `你的消息已经送达。${reason}`,
  };
}

export type FailedMessageRecoveryDecision =
  | { kind: "activate"; roleId: number }
  | { kind: "wait" }
  | { kind: "refresh"; roleId: number }
  | { kind: "open"; message: FailedMessageNotice }
  | { kind: "ignore" };


function positiveSafeInteger(value: string | null): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}


export function parseFailedMessageRecovery(
  search: string,
): FailedMessageRecoveryIntent | null {
  const params = new URLSearchParams(search);
  const roleId = positiveSafeInteger(params.get("role_id"));
  const messageId = positiveSafeInteger(params.get("failed_message_id"));
  return roleId && messageId ? { roleId, messageId } : null;
}


/** 判断失败是否发生在已入队之后：有持久消息编号与回复任务身份即为回复生成失败。 */
export function failedMessageReplyFailed(message: Message): boolean {
  return message.enqueueRejected !== true
    && /^\d+$/.test(message.id)
    && typeof message.jobId === "number"
    && Number.isSafeInteger(message.jobId)
    && message.jobId > 0;
}

export function findRecoverableFailedMessage(
  messages: readonly Message[],
  intent: FailedMessageRecoveryIntent,
  currentRoleId: number | null | undefined,
): FailedMessageNotice | null {
  if (Number(currentRoleId) !== intent.roleId) return null;
  const message = messages.find((item) => (
    item.id === String(intent.messageId)
    && item.role === "user"
    && item.deliveryState === "failed"
  ));
  return message
    ? { id: message.id, content: message.content, replyFailed: failedMessageReplyFailed(message), ...(message.replyErrorCode ? { errorCode: message.replyErrorCode } : {}) }
    : null;
}


export function resolveFailedMessageRecovery({
  intent,
  currentRoleId,
  loadedRoleId,
  historyPending,
  historyRefreshed = false,
  messages,
}: {
  intent: FailedMessageRecoveryIntent | null;
  currentRoleId: number | null | undefined;
  loadedRoleId: number | null | undefined;
  historyPending: boolean;
  historyRefreshed?: boolean;
  messages: readonly Message[];
}): FailedMessageRecoveryDecision {
  if (!intent) return { kind: "ignore" };
  if (Number(currentRoleId) !== intent.roleId) {
    return { kind: "activate", roleId: intent.roleId };
  }
  if (Number(loadedRoleId) !== intent.roleId || historyPending) {
    return { kind: "wait" };
  }
  const message = findRecoverableFailedMessage(messages, intent, currentRoleId);
  if (message) return { kind: "open", message };
  return historyRefreshed
    ? { kind: "ignore" }
    : { kind: "refresh", roleId: intent.roleId };
}
