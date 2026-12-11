import type { MemoryAction, MemoryRecord } from "~/lib/api";

const labels = {
  current: "当前有效",
  ttl_expired: "保留期已过",
  user_forgotten: "已主动遗忘",
  forgotten_source: "因遗忘来源而停用",
  source_corrected: "纠正后失效",
  user_marked_incorrect: "已标为不正确",
  continuity_hidden: "已暂停使用",
  validity_inactive: "旧版本已失效",
  archived: "已归档",
  source_ineligible: "来源当前不可用",
  invalid_time: "有效期信息不可用",
  not_yet_effective: "尚未生效",
};

export function memoryHistoryLabel(record: MemoryRecord): string {
  return labels[record.presentation?.reason || "source_ineligible"] || "历史记录";
}

export function memoryHistoryNotice(record: MemoryRecord): string {
  if (record.presentation?.reason === "continuity_hidden") {
    return "这条记忆已暂停用于当前记忆召回和关系脉络，原记录仍保留。撤销暂停只移除此项限制；保留期、来源等其他有效性条件仍需满足。";
  }
  if (record.presentation?.correction_authority_active) {
    return "短期保留期已过；你确认的纠正仍用于约束旧事实，直到再次纠正或遗忘。";
  }
  if (record.presentation?.reason === "user_forgotten" || record.presentation?.reason === "forgotten_source") {
    return "仅为你保留查看记录；TA 在这个角色的全部时间线中都不会再使用这段内容。";
  }
  if (record.presentation?.reason === "ttl_expired") {
    if (record.memory_type !== "short_term") {
      return "已超过记录的保留期，移出当前图谱；原始聊天和已有派生内容不会因此自动删除。";
    }
    return "已退出普通短期记忆召回。保留记录不代表仍在使用；原始聊天和已有派生内容不会因此自动删除。";
  }
  return "当前不在记忆图谱中使用，保留原记录供你查看。";
}

export function reversibleHistoryAction(record: MemoryRecord): { action: MemoryAction; label: string } | null {
  if (record.presentation?.reason === "user_marked_incorrect") {
    return { action: "mark_incorrect", label: "撤销不正确标记" };
  }
  if (record.presentation?.reason === "continuity_hidden") {
    return { action: "hide_from_continuity", label: "撤销暂停使用" };
  }
  return null;
}
