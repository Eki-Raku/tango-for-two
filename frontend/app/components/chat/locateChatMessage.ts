/** 聚焦已展示的消息。较旧记录交由定位窗口加载。 */
export function focusChatMessage(id: number, scroller: HTMLElement | null, reducedMotion: boolean): boolean {
  const element = scroller?.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
  if (!element) return false;
  element.scrollIntoView({ block: "center", behavior: reducedMotion ? "instant" : "smooth" });
  element.focus({ preventScroll: true });
  return true;
}
