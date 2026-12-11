/** 已知标签只转换展示；其他自定义标签保留原文，分类和编辑资格不变。 */
const LABELS: Record<string, string> = {
  workshop: "初始设定", trait: "特质", world: "世界背景", memory: "经历",
  life: "日常生活", solo: "独自经历", diary: "日记", reflection: "感想",
  preference: "偏好", format: "表达方式", possession: "持有物品",
  identity: "身份信息",
  dialogue_event: "对话事件", experience: "经历",
  shared_history: "共同经历",
};

// 编辑资格独立于展示词典；新增翻译不会改变标签的可编辑性。
const SYSTEM_TAGS = new Set([
  "workshop", "trait", "world", "memory", "life", "solo", "diary", "reflection", "preference", "format",
]);

export function memoryTagLabel(tag: string): string {
  if (Object.hasOwn(LABELS, tag)) return LABELS[tag];
  return tag;
}

export function isSystemMemoryTag(tag: string): boolean {
  return SYSTEM_TAGS.has(tag);
}

/** 编辑用户标签时保留已有系统标签，避免把中文展示名写回存储。 */
export function mergeMemoryTagEdits(original: string[], edited: string[]): string[] {
  return Array.from(new Set([...original.filter(isSystemMemoryTag), ...edited]));
}
