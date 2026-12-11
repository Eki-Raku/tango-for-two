import type { CompanionLifeSnapshot } from "~/lib/api";

export type CompactRoleStatusKind = "available" | "delayed" | "blocked" | "sleeping" | "typing" | "unknown";
export type RoleStatus = "online" | "offline" | "busy" | "unknown";

/** 公开角色状态的唯一词典；网络连接与读取进度不属于角色状态。 */
export const ROLE_STATUS_LABELS: Record<RoleStatus, string> = {
  online: "在线",
  offline: "离线",
  busy: "忙碌",
  unknown: "未知",
};

const PRESENCE_STATUS: Record<string, RoleStatus> = {
  available: "online", typing: "online",
  quiet: "offline", sleeping: "offline",
  occupied: "busy", delayed: "busy", blocked: "busy",
};

function roleStatus(kind: string) {
  const status = Object.hasOwn(PRESENCE_STATUS, kind) ? PRESENCE_STATUS[kind] : "unknown";
  return { kind: status, label: ROLE_STATUS_LABELS[status] };
}

export function compactRoleStatusLabel({ connected, kind }: {
  connected: boolean; kind: CompactRoleStatusKind;
}): string {
  return roleStatus(connected ? kind : "unknown").label;
}

/** quiet 仅由后端睡眠安排产生；away 表示资料不足，不能当成离线。 */
export function chatActivityIndicator({ snapshot, status, roleId, isTyping = false }: {
  snapshot: CompanionLifeSnapshot | null;
  status: string;
  roleId: number;
  isTyping?: boolean;
}) {
  if (!snapshot || snapshot.role_id !== roleId || (status !== "current" && status !== "updating")) {
    return roleStatus(roleId > 0 && isTyping ? "typing" : "unknown");
  }
  return roleStatus(snapshot.presence_state);
}

export type RoleDayPhase = "dawn" | "day" | "dusk" | "night";

export function resolveRoleDayPhase(roleLocalTime?: string | null): {
  phase: RoleDayPhase;
  phaseLabel: string;
  clockText: string;
} {
  if (!roleLocalTime) {
    return { phase: "day", phaseLabel: "昼", clockText: "--:--" };
  }
  const timeMatch = roleLocalTime.match(/T(\d{2}):(\d{2})/);
  const hour = timeMatch ? Number(timeMatch[1]) : 12;
  const clockText = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : roleLocalTime.slice(11, 16) || "--:--";
  if (hour >= 5 && hour < 9) return { phase: "dawn", phaseLabel: "晨", clockText };
  if (hour >= 9 && hour < 17) return { phase: "day", phaseLabel: "昼", clockText };
  if (hour >= 17 && hour < 21) return { phase: "dusk", phaseLabel: "昏", clockText };
  return { phase: "night", phaseLabel: "夜", clockText };
}
