/**
 * 初次贴底后跟随异步布局；用户操作立即让出滚动控制。
 * 调用方在消息集合变化、会话切换及卸载时清理，不轮询或定时强拉。
 */
export function followInitialChatLayout(
  container: HTMLDivElement,
  anchor: () => void = () => container.scrollTo({ top: container.scrollHeight, behavior: "auto" }),
): () => void {
  const content = container.firstElementChild;
  if (!content || typeof ResizeObserver === "undefined") return () => {};

  let active = true;
  let frame = 0;
  let anchoredTop = container.scrollTop;
  let height = container.clientHeight;
  let range = container.scrollHeight;

  const stop = () => {
    if (!active) return;
    active = false;
    observer.disconnect();
    cancelAnimationFrame(frame);
    container.removeEventListener("wheel", stop);
    container.removeEventListener("touchstart", stop);
    container.removeEventListener("pointerdown", stop);
    container.removeEventListener("keydown", handleKey);
    container.removeEventListener("scroll", handleScroll);
  };
  const handleKey = (event: KeyboardEvent) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) stop();
  };
  const handleScroll = () => {
    // 无输入事件的辅助技术滚动也让出控制；布局变化造成的钳位不算用户上滚。
    if (height === container.clientHeight && range === container.scrollHeight
      && container.scrollTop < anchoredTop - 1) stop();
  };
  const observer = new ResizeObserver(() => {
    if (!active || (height === container.clientHeight && range === container.scrollHeight)) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!active) return;
      height = container.clientHeight;
      range = container.scrollHeight;
      anchor();
      anchoredTop = container.scrollTop;
    });
  });
  container.addEventListener("wheel", stop, { passive: true });
  container.addEventListener("touchstart", stop, { passive: true });
  container.addEventListener("pointerdown", stop, { passive: true });
  container.addEventListener("keydown", handleKey);
  container.addEventListener("scroll", handleScroll);
  observer.observe(content);
  observer.observe(container);
  return stop;
}

/** 键盘或编辑区改变可视高度时，延续改变前的阅读位置；不接管消息追加。 */
export function followChatViewportResize(container: HTMLDivElement): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let height = container.clientHeight;
  let pinned = container.scrollHeight - container.scrollTop - height < 80;
  const onScroll = () => {
    // 浏览器可能先派发布局引发的 scroll，再派发 ResizeObserver。
    // 此时必须保留缩高前的贴底状态，不能把布局变化当成用户上翻。
    if (height === container.clientHeight) {
      pinned = container.scrollHeight - container.scrollTop - height < 80;
    }
  };
  const observer = new ResizeObserver(() => {
    const nextHeight = container.clientHeight;
    if (nextHeight === height) return;
    height = nextHeight;
    if (pinned) container.scrollTo({ top: container.scrollHeight, behavior: "instant" });
  });
  container.addEventListener("scroll", onScroll, { passive: true });
  observer.observe(container);
  return () => {
    observer.disconnect();
    container.removeEventListener("scroll", onScroll);
  };
}
