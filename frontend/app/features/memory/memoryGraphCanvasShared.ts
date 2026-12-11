import { parseUtcDate } from "~/lib/utc-date";
/**
 * 记忆图谱画布共享模块（类型与纯函数工具）
 *
 * 职责：收敛 MemoryGraphCanvas 与 MemoryGraphCanvasView 之间重复的类型定义与无状态工具函数，
 *       作为两个视图文件的公共叶子依赖，消除源码级重复、统一单一事实来源。
 *
 * 边界：仅包含类型与纯函数（clamp / 标签拆分 / 日期格式化 / 节点语义标签 / 键盘激活等），
 *       不持有任何 React 状态、副作用或组件。
 *
 * 依赖方向：本模块只向下依赖 react 类型、~/lib/api、./memoryGraphModel，
 *           绝不反向 import 主视图文件，避免运行时环。
 * 自 MemoryGraphCanvas.tsx / MemoryGraphCanvasView.tsx 顺序保真迁出。
 */

import type { KeyboardEvent } from "react";
import type { MemoryAction, MemoryProvenance, MemoryRecord } from "~/lib/api";
import type { MemoryGraphNode } from "./memoryGraphModel";
export { memoryTagLabel } from "./memoryTagPresentation";

export type MemoryGraphCanvasProps = {
  shortTerm: MemoryRecord[];
  longTerm: MemoryRecord[];
  loading: boolean;
  readOnly?: boolean;
  displayTimezone?: string;
  requestedMemoryId?: number | null;
  onForget: (id: number) => Promise<void>;
  onUpdate: (
    id: number,
    payload: { expected_revision_id?: string; summary?: string; content?: string; tags?: string[]; importance?: number },
  ) => Promise<void>;
  onLoadProvenance: (id: number) => Promise<MemoryProvenance>;
  onSetMemoryAction: (id: number, action: MemoryAction, enabled: boolean) => Promise<MemoryRecord | void>;
};

export type ViewTransform = {
  x: number;
  y: number;
  scale: number;
};

export type GraphSize = {
  width: number;
  height: number;
};

export type DragState =
  | { type: "stage"; pointerId: number; startX: number; startY: number; origin: ViewTransform; startingNodeId?: number }
  | {
      type: "node";
      pointerId: number;
      nodeId: number;
      startX: number;
      startY: number;
      origin: ViewTransform;
      startedAt: number;
      requiresLongPress: boolean;
      moved: boolean;
    };

/** 将数值夹在 [min, max] 区间内的纯函数。 */
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 节点拖拽超过该像素阈值即视为拖拽而非点击。 */
export const NODE_DRAG_CLICK_THRESHOLD = 4;

/** 粗指针（触屏）长按拖拽需达到的最短按住时长（毫秒），用于保护普通点按。 */
export const COARSE_NODE_DRAG_HOLD_MS = 320;

/** 将记忆节点种类映射为中文语义标签。 */
export const memoryKindLabel = (kind: MemoryGraphNode["kind"]) =>
  kind === "long_term" ? "长期记忆" : "短期记忆";

/**
 * 记忆节点键盘激活：处理 Enter / Space 触发选择，并在拖拽手势占有时抑制。
 * @param event 键盘事件（仅需 key / preventDefault / stopPropagation）
 * @param blockedByDrag 是否正被拖拽手势占用，占用时返回 false 不激活
 * @param activate 激活回调
 * @returns 是否处理了该按键
 */
export function handleMemoryNodeKeyboardActivation(
  event: Pick<KeyboardEvent<SVGGElement>, "key" | "preventDefault" | "stopPropagation">,
  blockedByDrag: boolean,
  activate: () => void,
): boolean {
  if (event.key !== "Enter" && event.key !== " ") return false;
  event.preventDefault();
  event.stopPropagation();
  if (blockedByDrag) return false;
  activate();
  return true;
}

/** 将标签输入字符串拆分为去重后的标签数组（支持中英文逗号与空白分隔）。 */
export const splitTags = (value: string) =>
  Array.from(
    new Set(
      value
        .split(/[,，\s]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );

/** 按账号展示时区格式化记忆时间戳，缺失或非法日期保留既有反馈。 */
export const formatDate = (value?: string, displayTimezone = "Asia/Shanghai") => {
  if (!value) return "未记录";
  const date = parseUtcDate(value);
  if (Number.isNaN(date.getTime())) return value;
  const options: Intl.DateTimeFormatOptions = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: displayTimezone || "Asia/Shanghai",
  };
  try {
    return date.toLocaleString("zh-CN", options);
  } catch {
    return date.toLocaleString("zh-CN", { ...options, timeZone: "Asia/Shanghai" });
  }
};

/** 长期记忆节点按重要度映射填充透明度。 */

/** 生活记忆记录真实结果，不能把原计划标题当成完成证明。 */
export function lifeResultLabel(record: MemoryRecord): string {
  const activity = record.metadata?.life_activity;
  if (!activity || typeof activity !== "object") return "";
  const outcome = (activity as Record<string, unknown>).outcome;
  return outcome === "blocked" ? "遇到阻碍" : outcome === "completed" ? "已完成" : outcome === "advanced" ? "有进展" : "生活记录";
}

/** 根据生活来源元数据说明展开限制，不补造来源链接或节点核验结果。 */
export function lifeSourceNotice(record: MemoryRecord): string {
  const activity = record.metadata?.life_activity;
  if ((record.memory_type !== "short_term" && record.memory_type !== "long_term")
    || record.metadata?.subject !== "role"
    || !activity || typeof activity !== "object" || Array.isArray(activity)) return "";
  const { activity_key: key, node_id: nodeId } = activity as Record<string, unknown>;
  return typeof key === "string" && key.trim().length > 0 && key.length <= 80
    && typeof nodeId === "number" && Number.isSafeInteger(nodeId) && nodeId > 0
    ? "这是角色的生活记录，没有登记对话来源。"
    : "";
}

export function memoryDisplayTitle(record: MemoryRecord): string {
  return record.summary?.trim() || "记忆";
}
