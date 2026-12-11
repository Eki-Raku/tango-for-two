export function readCommit(payload: unknown, component: string): string {
  const data = payload as { component?: string; commit?: string };
  if (data?.component !== component || typeof data.commit !== "string"
    || (data.commit !== "unknown" && !/^[0-9a-f]{40}$/.test(data.commit))) throw new Error("版本响应无效");
  return data.commit;
}

export function businessInput(utc: string): string {
  return new Date(new Date(utc).getTime() + 8 * 3600000).toISOString().slice(0, 19);
}

export function targetUtc(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) throw new Error("请输入完整目标时间");
  const normalized = value.length === 16 ? `${value}:00` : value;
  const date = new Date(`${normalized}+08:00`);
  if (!Number.isFinite(date.getTime()) || businessInput(date.toISOString()) !== normalized) throw new Error("目标日期或时间无效");
  return date.toISOString();
}

export type ClockState = {
  scope: "account"; account_id: string; clock_version: string; current_utc: string; real_utc: string; can_apply: boolean;
  inflight_counts: Record<string, number>;
};
export type ClockPreview = ClockState & {
  target_utc: string; direction: "forward" | "backward"; confirmation?: string;
  conflicts: { account_id: string; role_id: number; role_name: string; kind?: string; reasons: string[] }[];
  blockers: string[]; notes?: string[];
};

export function validateClockState(data: ClockState, accountId: string): ClockState {
  if (!accountId || data.scope !== "account" || data.account_id !== accountId) {
    throw new Error("时钟范围不符，请重新读取");
  }
  return data;
}

export function validateClockPreview(data: ClockPreview, target: string, accountId: string): ClockPreview {
  validateClockState(data, accountId);
  if (Date.parse(data.target_utc) !== Date.parse(target)
    || !["forward", "backward"].includes(data.direction) || !Array.isArray(data.conflicts)
    || data.conflicts.some(role => role.account_id !== accountId)
    || !Array.isArray(data.blockers) || (data.can_apply && (data.blockers.length > 0 || !data.confirmation))) {
    throw new Error("预览已失效，请重新读取");
  }
  return data;
}
