export type BoundedRead = { controller: AbortController; timedOut: boolean };
export const READ_TIMEOUT_MS = 15_000;

/** 读取期限独立于传输取消；离页或超时释放等待，调用方继续核对请求归属。 */
export function readWithinDeadline<T>(request: BoundedRead, read: () => Promise<T>, timeoutMessage = "读取超时，请重试"): Promise<T> {
  let timer: number;
  let stopped: () => void;
  return new Promise<T>((resolve, reject) => {
    stopped = () => reject(new Error(request.timedOut ? timeoutMessage : "生活状态读取已停止"));
    request.controller.signal.addEventListener("abort", stopped, { once: true });
    timer = window.setTimeout(() => {
      request.timedOut = true;
      request.controller.abort();
    }, READ_TIMEOUT_MS);
    if (request.controller.signal.aborted) stopped();
    else Promise.resolve().then(read).then(resolve, reject);
  }).finally(() => {
    window.clearTimeout(timer);
    request.controller.signal.removeEventListener("abort", stopped);
  });
}
