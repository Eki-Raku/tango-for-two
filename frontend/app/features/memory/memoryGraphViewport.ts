import { clamp, type ViewTransform } from "./memoryGraphCanvasShared";
type Point = { x: number; y: number };

/** 锚定指针所在世界坐标，缩放后仍停留在同一屏幕位置。 */
export function zoomViewAt(view: ViewTransform, point: Point, scale: number): ViewTransform {
  const nextScale = clamp(scale, 0.45, 2.8);
  return { scale: nextScale, x: point.x - (point.x - view.x) * nextScale / view.scale, y: point.y - (point.y - view.y) * nextScale / view.scale };
}

/** 普通双轴滚动平移；浏览器捏合生成的 Ctrl+wheel 才缩放，并换算行/页单位。 */
export function wheelView(view: ViewTransform, event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey">, point: Point, units: Point, height: number): ViewTransform {
  const deltaUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
  if (event.ctrlKey) return zoomViewAt(view, point, view.scale * Math.exp(-event.deltaY * deltaUnit * 0.01));
  return { ...view, x: view.x - event.deltaX * deltaUnit * units.x, y: view.y - event.deltaY * deltaUnit * units.y };
}
