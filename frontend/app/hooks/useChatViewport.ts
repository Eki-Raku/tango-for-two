import { useEffect, type RefObject } from "react";

/** 虚拟键盘收起或展开时按可视高度分配聊天空间；缩放时保留浏览器的放大行为。 */
export function useChatViewport(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = ref.current;
    if (!enabled || !viewport || !element) return;
    const resize = () => {
      if (viewport.scale !== 1) return;
      element.style.height = `${viewport.height}px`;
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      element.style.removeProperty("height");
    };
  }, [enabled, ref]);
}
