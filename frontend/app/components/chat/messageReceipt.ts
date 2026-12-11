type ReceiptMessage = {
  role: "user" | "assistant";
  roleReadAt?: number;
  deliveryState?: "sending" | "sent" | "failed";
};

export type MessageReceipt = { index: number; label: "已送达" | "已读" };

/**
 * 计算已读回执（G-H5）：只跟在我方最后一条消息后面。
 * 仅使用后端逐消息持久已读事实；输入状态或其他回复不推导已读。
 * 最后一条我方消息仍在发送或已失败时不显示回执。
 */
export function lastUserMessageReceipt(
  messages: readonly ReceiptMessage[],
  _roleTyping?: boolean,
): MessageReceipt | null {
  let index = messages.length - 1;
  while (index >= 0 && messages[index].role !== "user") index -= 1;
  if (index < 0) return null;
  const state = messages[index].deliveryState ?? "sent";
  if (state !== "sent") return null;
  const readAt = messages[index].roleReadAt;
  const answered = typeof readAt === "number" && Number.isFinite(readAt) && readAt > 0;
  return { index, label: answered ? "已读" : "已送达" };
}
