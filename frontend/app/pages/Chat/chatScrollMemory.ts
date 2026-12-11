/** 每个会话最后的滚动位置，仅存在内存中，最多保留 24 条（按最近使用淘汰）。 */
const scrollByConversation = new Map<string, { top: number; atBottom: boolean }>();

/** 读取某个会话上次离开时的滚动位置。 */
export function recallConversationScroll(key: string) {
  return scrollByConversation.get(key);
}

/** 记录会话滚动位置，并把它移到最近使用的位置。 */
export function rememberConversationScroll(key: string, top: number, atBottom: boolean) {
  if (!key) return;
  scrollByConversation.delete(key);
  scrollByConversation.set(key, { top, atBottom });
  if (scrollByConversation.size > 24) scrollByConversation.delete(scrollByConversation.keys().next().value!);
}
