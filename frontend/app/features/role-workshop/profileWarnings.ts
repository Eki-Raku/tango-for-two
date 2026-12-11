import type { FieldKey, WorkshopWarning } from "./types";

/** 保留可读且有实际内容的资料提示，过滤非面向用户的内部来源诊断（如未联网检索提示）。 */
export function normalizeProfileWarnings(value: unknown): WorkshopWarning[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || typeof item.message !== "string") return [];
    const message = item.message.trim();
    if (!message || message.includes("本次生成未参考联网来源")) return [];
    const code = typeof item.code === "string" ? item.code.trim() : "LLM_NOTE";
    if (code === "WS_NO_SEARCH_SOURCES") return [];
    const shard = typeof item.shard === "string" ? item.shard.trim() : "";
    const warning = { code, message, ...(shard ? { shard } : {}) };
    const key = JSON.stringify(warning);
    if (seen.has(key)) return [];
    seen.add(key);
    return [warning];
  });
}

/** 只有成功替换字段时更新它的资料提示，其他字段及档案级提示仍然保留。 */
export function replaceFieldWarnings(current: unknown, incoming: unknown, field: FieldKey): WorkshopWarning[] {
  return normalizeProfileWarnings([
    ...normalizeProfileWarnings(current).filter((warning) => warning.shard !== field),
    ...normalizeProfileWarnings(incoming),
  ]);
}
