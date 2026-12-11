export type NodeFootprint = { left: number; right: number; top: number; bottom: number };
export type GraphTypography = { fontSize: number; fontFamily: string; measure: (text: string) => number };
export type NodeLabelLayout = { lines: string[]; width: number; fontSize: number; lineHeight: number; footprint: NodeFootprint };

export const defaultGraphTypography: GraphTypography = {
  fontSize: 14, fontFamily: "sans-serif",
  measure: (text) => Array.from(text).reduce((sum, char) => sum + (/[^\x00-\xff]/.test(char) ? 14 : 8), 0),
};

/** 测量换行标题；命中区域与显示文字共用同一份几何数据。 */
export function layoutMemoryLabel(label: string, typography: GraphTypography, maxWidth: number): NodeLabelLayout {
  const lines: string[] = [];
  let line = "";
  const chars = Array.from(label);
  for (const char of chars) {
    if (line && typography.measure(line + char) > maxWidth) { lines.push(line); line = ""; }
    line += char;
  }
  if (line) lines.push(line);
  // 图内最多两行；显示、避碰与命中使用相同尺寸，完整摘要留在预览中。
  if (lines.length > 2) {
    lines.length = 2;
    let tail = lines[1];
    while (tail && typography.measure(tail + "…") > maxWidth) tail = Array.from(tail).slice(0, -1).join("");
    lines[1] = tail + "…";
  }
  const width = Math.max(...lines.map(typography.measure), 0);
  const lineHeight = typography.fontSize * 1.5;
  const halfHeight = Math.max(22, lines.length * lineHeight / 2 + 6);
  return { lines, width, fontSize: typography.fontSize, lineHeight,
    footprint: { left: 22, right: Math.max(22, 15 + width + 6), top: halfHeight, bottom: halfHeight } };
}

export function footprintOverlap(a: NodeFootprint & { x: number; y: number }, b: NodeFootprint & { x: number; y: number }, gap = 8) {
  return { x: Math.min(a.x + a.right, b.x + b.right) - Math.max(a.x - a.left, b.x - b.left) + gap,
    y: Math.min(a.y + a.bottom, b.y + b.bottom) - Math.max(a.y - a.top, b.y - b.top) + gap };
}
