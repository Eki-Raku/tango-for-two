import type { ProactiveFeedbackCapabilities } from "~/lib/api";

type SafeEventPoolMetadata = {
  event_type?: string;
  title?: string;
  summary?: string;
  diagnostic?: Record<string, unknown>;
};


const SAFE_EVENT_REASONS: Record<string, string> = {
  care_check: "想来看看你现在过得怎么样",
  quiet_companion: "想安静地陪你一会儿",
  memory_echo: "想起了你们聊过的一件事",
  daily_share: "想和你分享今天的一件小事",
  small_happening: "想和你分享刚刚发生的一件小事",
  repair_offer: "想让刚才的气氛柔和一点",
};


export function proactiveContactReason(metadata?: SafeEventPoolMetadata): string {
  const eventType = String(metadata?.event_type || "").trim().toLowerCase();
  return SAFE_EVENT_REASONS[eventType] || "只是想和你说说话";
}


export function proactiveFeedbackCapabilities(metadata: unknown): ProactiveFeedbackCapabilities {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {
      less_like_this: false,
      suppress_source: false,
      reduce_today: false,
      pause: false,
    };
  }
  const capabilities = metadata as Record<string, unknown>;
  return {
    less_like_this: capabilities.less_like_this === true,
    suppress_source: capabilities.suppress_source === true,
    reduce_today: capabilities.reduce_today === true,
    pause: capabilities.pause === true,
  };
}
