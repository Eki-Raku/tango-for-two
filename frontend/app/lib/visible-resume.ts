export function subscribeVisibleResume(callback: () => void): () => void {
  let lastResume = -Infinity;
  let eventType = "";
  const resume = (event: Event) => {
    if (document.visibilityState === "hidden") {
      lastResume = -Infinity;
      return;
    }
    const now = performance.now();
    if (event.type !== eventType && now - lastResume < 150) return;
    lastResume = now;
    eventType = event.type;
    callback();
  };
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  return () => {
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}
