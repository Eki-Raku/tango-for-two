/** 非空草稿最多每 3 秒上报一次 typing（按角色计）。 */
export const TYPING_SIGNAL_INTERVAL_MS = 3000;

/**
 * 纯时间节流器：同一角色在窗口内只放行一次 typing 上报。
 * 注入 now 便于确定性测试。
 */
export function createTypingSignalThrottle(intervalMs = TYPING_SIGNAL_INTERVAL_MS) {
  const lastSentAtByRole = new Map<number, number>();
  return {
    tryAcquire(roleId: number, now: number): boolean {
      const previous = lastSentAtByRole.get(roleId);
      if (previous !== undefined && now - previous < intervalMs) return false;
      lastSentAtByRole.set(roleId, now);
      return true;
    },
    reset(): void {
      lastSentAtByRole.clear();
    },
  };
}

export type ChatTypingSignalThrottle = ReturnType<typeof createTypingSignalThrottle>;
