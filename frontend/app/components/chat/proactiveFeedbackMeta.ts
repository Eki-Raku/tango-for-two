import { CalendarMinus, EyeOff, Pause, TrendingDown, type LucideIcon } from "lucide-react";

import type { ProactiveFeedbackAction, ProactiveFeedbackCapabilities } from "~/lib/api";

export function isProactiveContactMessage(message: { source?: string }): boolean {
  return message.source === "proactive_contact";
}

export type PendingProactiveFeedback = {
  roleId: number;
  chapterId: number;
  proactiveEventId: number;
  reason: string;
  capabilities: ProactiveFeedbackCapabilities;
};

export type ProactiveFeedbackState = {
  kind: "idle" | "submitting" | "success" | "error";
  action?: ProactiveFeedbackAction;
  message?: string;
};

export const PROACTIVE_FEEDBACK_ACTIONS: Array<{
  action: ProactiveFeedbackAction;
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  {
    action: "less_like_this",
    label: "少发这种",
    description: "降低这类主动联系的出现频率。",
    icon: TrendingDown,
  },
  {
    action: "suppress_source",
    label: "不要再提这件事",
    description: "以后不再用这件事发起联系。",
    icon: EyeOff,
  },
  {
    action: "reduce_today",
    label: "今天少联系",
    description: "只降低今天剩余时间的联系频率。",
    icon: CalendarMinus,
  },
  {
    action: "pause",
    label: "暂停联系",
    description: "暂停主动联系，可在角色设置中恢复。",
    icon: Pause,
  },
];
