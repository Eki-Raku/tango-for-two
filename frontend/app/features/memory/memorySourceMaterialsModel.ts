import type { MemoryProvenance, MemoryRecord, MemorySourceMaterialPage, MemorySourceUnavailableReason } from "../../lib/api/memory";

export function shouldReadMemoryMaterials(record: MemoryRecord, provenance: MemoryProvenance, lifeRecord: boolean): boolean {
  return lifeRecord || provenance.source_summary.memory_sources.length > 0 || Boolean(record.source_memory_ids?.length);
}

export function unavailableMemoryMaterialText(reason: MemorySourceUnavailableReason): string {
  switch (reason) {
    case "permission_denied": return "无查看权限";
    case "missing_source": return "来源记忆已不存在或不再允许查看，无法核对当时的资料。";
    case "source_changed": return "来源记忆版本已变化，无法核对当时的资料。";
    case "source_expired": return "来源记忆已过期，无法核对当时的资料。";
    default: return "来源记忆已失效或不再允许查看，无法核对当时的资料。";
  }
}

export function emptyMemoryMaterialsText(reason: MemorySourceMaterialPage["empty_reason"]): string {
  if (reason === "unverifiable_source_snapshot")
    return "来源记忆的当时修订无法可靠核查，暂不展示资料。";
  return "这条记忆没有登记来源记忆资料。";
}

export function memoryMaterialDate(value: number | null): string | undefined {
  if (value === null) return undefined;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
