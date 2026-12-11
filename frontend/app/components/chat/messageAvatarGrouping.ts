import { normalizeMessageTimestamp } from "./messageTimeGrouping";

type GroupableMessage = {
  role: "user" | "assistant";
  timestamp?: number;
};

/** 同一人连续消息归为一组的时间窗口（G-H2：2 分钟）。 */
export const MESSAGE_GROUP_WINDOW_MS = 2 * 60 * 1000;

/**
 * 判断第 index 条消息是否为消息组的组首（G-H2）。
 * 组首显示头像，气泡朝头像一侧切角充当"尾巴"。
 * 换人、与上一条间隔超过 2 分钟、或任一方缺少时间戳时都另起一组。
 */
export function isFirstMessageInGroup(messages: readonly GroupableMessage[], index: number): boolean {
  const current = messages[index];
  if (!current) return false;
  const previous = messages[index - 1];
  if (!previous || previous.role !== current.role) return true;
  const currentTime = normalizeMessageTimestamp(current.timestamp);
  const previousTime = normalizeMessageTimestamp(previous.timestamp);
  if (currentTime === null || previousTime === null) return true;
  return currentTime - previousTime > MESSAGE_GROUP_WINDOW_MS;
}
