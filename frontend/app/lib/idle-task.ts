type IdleTaskHost = {
  requestIdleCallback?: (callback: IdleRequestCallback) => number;
  cancelIdleCallback?: (handle: number) => void;
  setTimeout: (callback: () => void, delay?: number) => number;
  clearTimeout: (handle: number) => void;
};

export function scheduleIdleTask(
  task: () => void,
  host: IdleTaskHost = window,
): () => void {
  if (typeof host.requestIdleCallback === "function") {
    const handle = host.requestIdleCallback(() => task());
    return () => {
      host.cancelIdleCallback?.(handle);
    };
  }

  const handle = host.setTimeout(task, 0);
  return () => {
    host.clearTimeout(handle);
  };
}
