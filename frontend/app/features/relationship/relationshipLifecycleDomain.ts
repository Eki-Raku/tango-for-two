export type RelationshipLifecycleEffect =
  | "keep_history"
  | "keep_relationship"
  | "return_to_companion"
  | "disable_intimacy"
  | "pause_proactive"
  | "keep_proactive"
  | "manual_chat_available";

export type RelationshipLifecycleOperation = "end_romantic" | "pause_proactive";

export type RelationshipLifecycleImpactItem = {
  effect: RelationshipLifecycleEffect;
  title: string;
  detail: string;
  tone: "keep" | "change";
};

const IMPACT_COPY: Record<RelationshipLifecycleEffect, Omit<RelationshipLifecycleImpactItem, "effect">> = {
  keep_history: {
    title: "保留全部历史",
    detail: "聊天、记忆、日记、角色资料和上传内容都不会删除。",
    tone: "keep",
  },
  keep_relationship: {
    title: "关系保持不变",
    detail: "关系阶段、关系轨道和亲密关系授权都不会改变。",
    tone: "keep",
  },
  return_to_companion: {
    title: "回到普通陪伴",
    detail: "关系会回到普通陪伴，之后不会自动恢复恋爱关系。",
    tone: "change",
  },
  disable_intimacy: {
    title: "关闭亲密关系授权",
    detail: "停用恋爱表达和恋爱爱称。停用的称呼会改用账号称呼，普通昵称保留。",
    tone: "change",
  },
  pause_proactive: {
    title: "暂停主动联系",
    detail: "TA 不会再主动发起对话。",
    tone: "change",
  },
  keep_proactive: {
    title: "保留主动联系设置",
    detail: "仍按你已有的主动联系偏好执行。",
    tone: "keep",
  },
  manual_chat_available: {
    title: "仍可随时聊天",
    detail: "你仍可主动发消息，也可以之后在设置中重新开启。",
    tone: "keep",
  },
};

const IMPACT_ORDER: Record<RelationshipLifecycleOperation, RelationshipLifecycleEffect[]> = {
  end_romantic: ["keep_history", "return_to_companion", "disable_intimacy", "keep_proactive"],
  pause_proactive: ["keep_history", "keep_relationship", "pause_proactive", "manual_chat_available"],
};


export function canEndRomanticRelationship(
  relationshipTrack: string | null | undefined,
  allowIntimateRelationship: boolean,
): boolean {
  return allowIntimateRelationship || String(relationshipTrack || "").trim().toLowerCase() === "romantic";
}


export function canPauseProactiveContact(enabled: boolean | null | undefined): boolean {
  return enabled === true;
}


export function lifecycleImpactItems(
  op: RelationshipLifecycleOperation,
  rawItems: Array<{ effect?: unknown }> | null | undefined,
): RelationshipLifecycleImpactItem[] {
  const available = new Set(
    (Array.isArray(rawItems) ? rawItems : [])
      .map((item) => String(item?.effect || "").trim())
      .filter((effect): effect is RelationshipLifecycleEffect => effect in IMPACT_COPY),
  );
  return IMPACT_ORDER[op]
    .filter((effect) => available.has(effect))
    .map((effect) => ({ effect, ...IMPACT_COPY[effect] }));
}
