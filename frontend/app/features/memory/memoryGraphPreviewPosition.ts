import type { GraphSize } from "./memoryGraphCanvasShared";

export type MemoryPreviewAnchor = { memoryId: number; x: number; y: number };

/** 百分比屏幕坐标只受卡片与画布边界约束，不读取模拟节点或画布变换。 */
export function clampMemoryPreview(anchor: MemoryPreviewAnchor, viewport: GraphSize, card: GraphSize, bottom = viewport.height - 12): MemoryPreviewAnchor {
  const inset = 12;
  const clamp = (value: number, total: number, length: number) =>
    Math.max(inset, Math.min(Math.max(inset, total - length - inset), value * total / 100)) / total * 100;
  return { ...anchor, x: clamp(anchor.x, viewport.width, card.width),
    y: Math.max(inset, Math.min(Math.max(inset, bottom - card.height), anchor.y * viewport.height / 100)) / viewport.height * 100 };
}

/** 初次选择快照节点的屏幕位置；优先落在右侧，空间不足则落在左侧。 */
export function placeMemoryPreview(memoryId: number, point: { x: number; y: number }, viewport: GraphSize, card: GraphSize, bottom = viewport.height - 12): MemoryPreviewAnchor {
  const x = point.x + 24 + card.width <= viewport.width - 12 ? point.x + 24 : point.x - card.width - 24;
  return clampMemoryPreview({ memoryId, x: x / viewport.width * 100,
    y: Math.max(72, point.y - 40) / viewport.height * 100 }, viewport, card, bottom);
}
