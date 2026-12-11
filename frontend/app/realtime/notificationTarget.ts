export type NotificationTarget = {
  scope: string;
  roleId: number;
  chapterId: number;
  lineageId: string;
  roundKey: string;
};

export function notificationAccountScope(backendPath: string, accountId: string): string {
  return JSON.stringify([backendPath.replace(/\/+$/, ""), accountId]);
}

export function parseNotificationTarget(raw: unknown): NotificationTarget | null {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== "object") return null;
  const target = value as NotificationTarget;
  if (typeof target.scope !== "string" || !target.scope || target.scope.length > 1024
    || !Number.isSafeInteger(target.roleId) || target.roleId <= 0
    || !Number.isSafeInteger(target.chapterId) || target.chapterId <= 0
    || typeof target.lineageId !== "string" || !target.lineageId || target.lineageId.length > 128
    || typeof target.roundKey !== "string" || !target.roundKey || target.roundKey.length > 128) return null;
  return { scope: target.scope, roleId: target.roleId, chapterId: target.chapterId, lineageId: target.lineageId, roundKey: target.roundKey };
}

/** Use persisted identities, never role names or a time-based guessing window. */
export function notificationRoundKey(payload: Record<string, unknown>, proactive: boolean): string | null {
  const source = proactive || payload.source === "proactive" || payload.source === "proactive_contact" || payload.proactive_event_id != null ? "proactive" : "reply";
  const job = Number(source === "proactive" ? payload.proactive_event_id || payload.job_id : payload.job_id);
  if (Number.isSafeInteger(job) && job > 0) return `${source}:job:${job}`;
  const history = Number(payload.history_id);
  return Number.isSafeInteger(history) && history > 0 ? `${source}:history:${history}` : null;
}

export function notificationBelongsToAccount(target: NotificationTarget, backendPath: string, accountId: string): boolean {
  return target.scope === notificationAccountScope(backendPath, accountId);
}

/** Wait for the clicked conversation, and never jump inside a different life. */
export function notificationScrollDecision(target: NotificationTarget, current: {
  backendPath: string; accountId: string; sessionMatches: boolean;
  roleId: number; loadedRoleId: number | null; pending: boolean;
  chapterId?: number; lineageId?: string | null;
}): "wait" | "scroll" | "ignore" {
  if (!current.sessionMatches || !notificationBelongsToAccount(target, current.backendPath, current.accountId)) return "ignore";
  if (current.pending || current.roleId !== target.roleId || current.loadedRoleId !== target.roleId) return "wait";
  return current.chapterId === target.chapterId && current.lineageId === target.lineageId ? "scroll" : "ignore";
}
