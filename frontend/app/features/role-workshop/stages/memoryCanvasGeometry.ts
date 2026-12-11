/**
 * 记忆画布几何（G-V1–V6）：行列布局、镜头平移缩放、远景判定与 HUD 坐标。
 * 纯函数，不碰 DOM；参照 docs/design/gui/prototype/app.js 的布局与镜头部分。
 * 约定：屏幕坐标 = 视口中心 + 镜头偏移 (x, y) + 世界坐标 × s。
 */

/** 卡片之间的最小间距（G-V2）。 */
export const MEMORY_CARD_GAP = 14;
/** 缩放下限与上限。 */
export const CAMERA_MIN_SCALE = 0.4;
export const CAMERA_MAX_SCALE = 1.6;
/** 低于该缩放进入远景（G-V6）。 */
export const CAMERA_FAR_SCALE = 0.6;
/** 远景标题反向放大的上限（G-V6）。 */
export const CAMERA_FAR_TITLE_MAX = 1.8;
/** 鼠标与触屏的拖动判定阈值（G-V3）。 */
export const CAMERA_DRAG_SLOP_MOUSE = 5;
export const CAMERA_DRAG_SLOP_TOUCH = 8;
/** 回到中心的缓动时长（G-V4）。 */
export const CAMERA_RECENTER_MS = 420;
/** 方向键每次平移的距离。 */
export const CAMERA_KEY_STEP = 60;

export type Size = { w: number; h: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Camera = { x: number; y: number; s: number };

export const ORIGIN_CAMERA: Camera = { x: 0, y: 0, s: 1 };

/** 两个矩形在留出间距后是否仍然重叠。 */
export function rectsOverlap(a: Rect, b: Rect, gap = MEMORY_CARD_GAP): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

/** 把缩放限制在上下限之间。 */
export function clampScale(s: number): number {
  return Math.min(CAMERA_MAX_SCALE, Math.max(CAMERA_MIN_SCALE, s));
}

/**
 * 以视口内某点（相对视口中心的偏移 px, py）为锚缩放：锚点下的世界坐标保持不动。
 */
export function zoomAt(camera: Camera, px: number, py: number, nextScale: number): Camera {
  const s = clampScale(nextScale);
  return {
    x: px - ((px - camera.x) * s) / camera.s,
    y: py - ((py - camera.y) * s) / camera.s,
    s,
  };
}

/** 是否处于远景（G-V6）。 */
export function isFarView(camera: Camera): boolean {
  return camera.s < CAMERA_FAR_SCALE;
}

/** 远景标题反向放大倍数：1/缩放，上限 1.8；近景为 1。 */
export function farTitleScale(camera: Camera): number {
  return isFarView(camera) ? Math.min(CAMERA_FAR_TITLE_MAX, 1 / camera.s) : 1;
}

/** 视口中心对应的世界坐标格式化为 HUD 文本，例如 `X +0000 · Y -0120 · 100%`。 */
export function formatCameraHud(camera: Camera): string {
  const axis = (offset: number) => {
    const world = Math.round(-offset / camera.s);
    return `${world < 0 ? "-" : "+"}${String(Math.abs(world)).padStart(4, "0")}`;
  };
  return `X ${axis(camera.x)} · Y ${axis(camera.y)} · ${Math.round(camera.s * 100)}%`;
}

/** 回到中心的插值：三次缓出，progress ∈ [0, 1]。 */
export function recenterStep(from: Camera, progress: number): Camera {
  const p = Math.min(1, Math.max(0, progress));
  // 结束时直接落到原点，避免插值留下 -0 或浮点残差
  if (p === 1) return { ...ORIGIN_CAMERA };
  const k = 1 - Math.pow(1 - p, 3);
  return { x: from.x * (1 - k), y: from.y * (1 - k), s: from.s + (1 - from.s) * k };
}

/** 卡片编号：MEM-001 起（G-V5）。 */
export function memoryCardNo(index: number): string {
  return `MEM-${String(index + 1).padStart(3, "0")}`;
}

/** 阅读顺序的紧凑行列布局；宽度固定时追加不会移动已有卡片。 */
export function layoutReadingGrid(sizes: readonly Size[], width: number, height: number): Rect[] {
  const gap = MEMORY_CARD_GAP;
  const cardWidth = sizes[0]?.w ?? 260;
  const columns = Math.max(1, Math.floor((width - 32 + gap) / (cardWidth + gap)));
  const placed: Rect[] = [];
  let y = -height / 2 + 16;
  for (let index = 0; index < sizes.length; index += columns) {
    const row = sizes.slice(index, index + columns);
    row.forEach(({ w, h }, column) => placed.push({ x: -width / 2 + 16 + column * (cardWidth + gap), y, w, h }));
    y += Math.max(...row.map(item => item.h)) + gap;
  }
  return placed;
}
