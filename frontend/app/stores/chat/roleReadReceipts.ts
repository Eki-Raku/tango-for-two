import type { Message, RoleReadReceipt } from "./chatStoreTypes";

/** 把服务端事实应用到精确消息身份；重复与迟到通知不改变首次已读时间。 */
export function applyRoleReadReceipts(messages: Message[], receipts?: RoleReadReceipt[]): Message[] {
  const byId = new Map((receipts ?? [])
    .filter((item) => Number.isSafeInteger(item.history_id) && item.history_id > 0 && Number.isFinite(item.read_at) && item.read_at > 0)
    .map((item) => [String(item.history_id), item.read_at]));
  return messages.map((message) => message.role === "user" && !message.roleReadAt && byId.has(message.id)
    ? { ...message, roleReadAt: byId.get(message.id) }
    : message);
}
