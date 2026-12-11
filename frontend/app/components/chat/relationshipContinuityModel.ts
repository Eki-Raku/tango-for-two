import { parseUtcDate } from "~/lib/utc-date";
import { isDiaryDateKey } from "~/pages/Diary/diaryDateNavigation";
import type {
  MemoryDashboard,
  MemoryRecord,
  RelationshipPolicyResponse,
  RelationshipCognitionProjection,
} from "~/lib/api";

export type ContinuitySnapshot = {
  relationship: RelationshipPolicyResponse | null;
  dashboard: MemoryDashboard | null;
};

type ContinuityScope = {
  enabled: boolean;
  accountId: string | number;
  roleId: number;
  backendPath?: string;
};

export function continuityScopeKey({ enabled, accountId, roleId, backendPath }: ContinuityScope): string {
  if (!enabled || !String(accountId).trim() || roleId <= 0) return "";
  return JSON.stringify([backendPath || "", String(accountId), roleId]);
}

export function resolveContinuityResults(
  cached: ContinuitySnapshot | null | undefined,
  relationshipResult: PromiseSettledResult<RelationshipPolicyResponse>,
  dashboardResult: PromiseSettledResult<MemoryDashboard>,
): {
  snapshot: ContinuitySnapshot;
  relationshipFailed: boolean;
  dashboardFailed: boolean;
} {
  return {
    snapshot: {
      relationship: relationshipResult.status === "fulfilled"
        ? relationshipResult.value
        : cached?.relationship ?? null,
      dashboard: dashboardResult.status === "fulfilled"
        ? dashboardResult.value
        : cached?.dashboard ?? null,
    },
    relationshipFailed: relationshipResult.status === "rejected",
    dashboardFailed: dashboardResult.status === "rejected",
  };
}

function recordTimestamp(record: MemoryRecord): number {
  const parsed = parseUtcDate(record.updated_at || record.created_at || "").getTime();
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function newestFirst(records: MemoryRecord[]): MemoryRecord[] {
  return [...records].sort((left, right) => recordTimestamp(right) - recordTimestamp(left));
}

function isVisibleInContinuity(record: MemoryRecord): boolean {
  return record.metadata?.continuity_hidden !== true;
}

export function selectRecentMemories(dashboard: MemoryDashboard, limit = 2): MemoryRecord[] {
  const safeLimit = Math.max(0, Math.floor(limit));
  return newestFirst([...dashboard.short_term, ...dashboard.long_term].filter(isVisibleInContinuity)).slice(0, safeLimit);
}

export function selectLatestDiary(dashboard: MemoryDashboard): MemoryRecord | null {
  return [...dashboard.diary].sort((a, b) => (diaryRecordDate(b) || "").localeCompare(diaryRecordDate(a) || ""))[0] ?? null;
}

/** 日记归属日来自明确日期键，更新时间不代替角色业务日期。 */
export function diaryRecordDate(record: MemoryRecord): string | null {
  const value = record.memory_key?.match(/^diary-(\d{4}-\d{2}-\d{2})$/)?.[1]
    ?? record.title?.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  return value && isDiaryDateKey(value) ? value : null;
}

export function diaryRecordHref(record: MemoryRecord): string {
  const date = diaryRecordDate(record);
  return date ? `/diary?date=${date}` : "/diary";
}

export function continuityPreview(record: MemoryRecord, limit = 150): string {
  const source = record.summary?.trim() || record.content?.trim() || record.title?.trim() || "";
  const normalized = source.replace(/\s+/g, " ");
  const safeLimit = Math.max(2, Math.floor(limit));
  if (normalized.length <= safeLimit) return normalized;
  return `${normalized.slice(0, safeLimit - 1).trimEnd()}…`;
}

/** 只分开句末连接符/显式换行；句内分号与原始摘要不改写。 */
export function continuitySummaryItems(summary: string): string[] {
  return summary.split(/(?<=[。！？.!?])\s*[；;]\s*|\r?\n+/u).map(item => item.trim()).filter(Boolean);
}

/** 生活结果以正文充当长标题时使用显示回退，不把计划主题当成完成事实。 */
export function continuityMemoryTitle(record: MemoryRecord): string {
  const title = record.title?.trim() || "";
  const body = record.summary?.trim() || record.content?.trim() || "";
  const life = Boolean(record.metadata?.life_activity) || record.tags?.includes("life");
  if (life && (!title || (title.length > 48 && body.startsWith(title)))) return "生活记录";
  return title || "记忆";
}

export function continuityDate(record: MemoryRecord, displayTimezone = "Asia/Shanghai"): string {
  const parsed = parseUtcDate(record.updated_at || record.created_at || "");
  if (Number.isNaN(parsed.getTime())) return "时间未知";
  try {
    return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: displayTimezone || "Asia/Shanghai" }).format(parsed);
  } catch {
    return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: "Asia/Shanghai" }).format(parsed);
  }
}

export function selectVisibleCognition(
  value: RelationshipCognitionProjection | Record<string, unknown> | null | undefined,
): Array<{ title: string; items: Array<{ id: string; key: string; summary: string }> }> {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const sections: Array<[keyof RelationshipCognitionProjection, string]> = [
    ["user_model", "角色眼中的你"],
    ["shared_history", "共同经历"],
    ["relationship_model", "默契与未完事项"],
    ["role_adaptations", "相处方式"],
  ];
  return sections.flatMap(([key, title]) => {
    const raw = Array.isArray(source[key]) ? source[key] : [];
    const items = raw.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      const summary = String(record.summary || "").trim();
      if (!summary) return [];
      return [{
        id: String(record.id || record.key || summary),
        key: String(record.key || ""),
        summary,
      }];
    }).slice(0, 8);
    return items.length ? [{ title, items }] : [];
  });
}
