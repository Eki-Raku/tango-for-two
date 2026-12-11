import { Brain, Clock3, HeartHandshake, History, Leaf, MessageCircleMore, Radio, type LucideIcon } from "lucide-react";

export const capabilityNodes = [
  { id: "life", label: "日常生活", detail: "按自己的日程生活", core: true, icon: Clock3 },
  { id: "interest", label: "持续兴趣", detail: "继续研究与练习", core: false, icon: Leaf },
  { id: "sharing", label: "分享近况", detail: "有新鲜事时告诉你", core: false, icon: Radio },
  { id: "memory", label: "记忆", detail: "记住经历，也能纠正", core: true, icon: Brain },
  { id: "recall", label: "回顾往事", detail: "联系相关的旧事", core: false, icon: History },
  { id: "dialogue", label: "对话与身份", detail: "熟悉的角色，持续的交流", core: true, icon: MessageCircleMore },
  { id: "affect", label: "心情与关系", detail: "随相处自然变化", core: true, icon: HeartHandshake },
] as const satisfies ReadonlyArray<{ id: string; label: string; detail: string; core: boolean; icon: LucideIcon }>;
export type CapabilityNodeId = typeof capabilityNodes[number]["id"];
export type OptionalToggle = { enabled: boolean; disabled: boolean; busy: boolean; onChange: (enabled: boolean) => void };
export type OptionalState = { enabled: boolean; lineage_id?: string; revision?: string | number; effective?: boolean; reason?: string | null; last_outcome?: { state: string } | null;
  life?: { reason: string; last_outcome?: { state: string } | null };
  projects?: { active?: boolean; paused?: boolean; candidate?: boolean; status?: string }[];
  recent_outcome?: { kind: string } | null };
export type OptionalStates = Partial<Record<"interest" | "sharing" | "recall", OptionalState>>;
export function capabilityStateLabel(state: OptionalState | undefined) {
  if (!state) return "读取中";
  if (!state.enabled) return state.projects?.some(project => project.active || project.paused || project.candidate || ["active", "paused"].includes(project.status || "")) ? "未开启 · 项目已暂停" : "未开启";
  const reasons: Record<string, string> = {
    quiet_hours: "免打扰中", role_proactive_disabled: "需允许主动联系", proactive_disabled: "需允许主动联系",
    no_new_experience: "暂无新近况", budget_exhausted: "额度不足", budget_paused: "额度不足",
    recent_interaction: "刚聊过，暂不打扰", schedule_not_free: "正在忙", humanized_active: "正在回复",
    proactive_active: "正在处理分享", proactive_cooldown: "等待联系时机",
    sharing_context_unchanged: "近况已判断，等待情境变化",
    daily_generation_limit: "等待下一次日常活动", generation_interval: "等待下一次日常活动",
  };
  const reason = reasons[state.reason || state.life?.reason || ""];
  if (reason) return `已开启 · ${reason}`;
  if (state.last_outcome?.state === "budget_paused") return "已开启 · 上次额度不足";
  if (state.last_outcome?.state === "model_failed" || state.life?.last_outcome?.state === "model_failed" || state.recent_outcome?.kind === "technical_failure") return "已开启 · 上次未完成";
  return state.effective === false ? "已开启 · 暂不分享" : "已开启";
}
