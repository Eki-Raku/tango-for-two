type Eligibility = { reason: string; next_eligible_at: number | null; timezone_name?: string };

export function lifeEligibilityHint(state: Eligibility): string | undefined {
  const dailyLimit = state.reason === "daily_generation_limit";
  if (!dailyLimit && state.reason !== "generation_interval") return undefined;
  const fallback = "等待下一次日常活动";
  if (!state.timezone_name || !Number.isFinite(state.next_eligible_at) || Number(state.next_eligible_at) <= 0) return fallback;
  try {
    const formatted = new Intl.DateTimeFormat("zh-CN", {
      timeZone: state.timezone_name, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).format(new Date(Number(state.next_eligible_at) * 1000));
    return `下一次日常活动最早可尝试 ${formatted}（${state.timezone_name}），仍需可用账号额度与活动条件`;
  } catch {
    return fallback;
  }
}
