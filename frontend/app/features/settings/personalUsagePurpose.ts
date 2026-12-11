const PURPOSE_LABELS: Record<string, string> = {
  "chat.reply": "聊天",
  "chat.photo.describe": "理解聊天图片",
  "vision.inspect": "图像理解",
  "platform_models.test": "平台模型测试",
  "my_models.test": "自定义模型测试",
  "owner_models.web_search_test": "搜索模型测试",
  "search_api.web": "网页搜索",
  "search_api.image": "图片搜索",
  "chat.sticker.describe": "理解表情图片",
  "intent.detect": "理解消息",
  "memory.consolidate": "整理记忆",
  "memory.topic_boundary": "判断话题结束",
  "memory.deep_recall": "回顾往事",
  "diary.write": "写日记",
  "diary.review": "核对日记来源",
  "life.advance": "生活推进",
  "schedule.plan": "日程规划",
  "calendar.plan": "月历规划",
  "event.plan": "生活事件计划",
  "proactive.share": "主动分享",
  "embedding.recall": "记忆检索",
  "embedding.index": "记忆索引",
  "rerank.recall": "检索排序",
  "appearance.facts": "外观资料",
  "appearance.judge": "外观检查",
  "appearance.identity": "外观识别",
  "avatar.subject_localization": "图片主体定位",
  "workshop_task.profile_shard": "角色工坊",
  "character_workshop.memory": "工坊记忆",
  "image_client.generation": "图像生成",
  "image_client.reference_edit": "参考图生成",
  "image_search_client.image": "图片搜索",
  "image_search_client.web": "网页搜索",
  "avatar_text_facts.native_search": "角色资料搜索",
};

export function personalUsagePurposeLabel(purpose: string): string {
  const value = purpose.trim();
  if (!value) return "未记录用途";
  return Object.hasOwn(PURPOSE_LABELS, value) ? PURPOSE_LABELS[value] : `其他用途 · ${value}`;
}
