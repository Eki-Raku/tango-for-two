import type { HistoryMessage } from "~/lib/api/chat";
import { zonedCalendarDate } from "~/lib/zoned-calendar";
import { normalizeMessageTimestamp } from "./messageTimeGrouping";

/** 按账号显示时区生成稳定日期键；未记录时间的旧消息单独分组。 */
export function historyDateKey(timestamp: HistoryMessage["timestamp"], timezone = "Asia/Shanghai"): string {
  const value = normalizeMessageTimestamp(timestamp);
  if (value === null) return "日期不详";
  return zonedCalendarDate(value, timezone);
}

/** 把 YYYY-MM-DD 日期键写成列表分组标题，例如“2026年10月29日”。 */
export function formatDateHeading(key: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return match ? `${match[1]}年${Number(match[2])}月${Number(match[3])}日` : key;
}

/** 小写后变长的字符仍只占据原文中的一个位置，例如 İ 变成 i 加组合点。 */
function originalCharacterSpans(text: string) {
  const spans: { start: number; end: number }[] = [];
  let start = 0;
  for (const character of text) {
    const span = { start, end: start + character.length };
    for (let index = 0; index < character.toLowerCase().length; index++) spans.push(span);
    start = span.end;
  }
  return spans;
}

function searchText(text: string) {
  // Greek sigma has two lowercase forms depending on its surrounding letters.
  return text.toLowerCase().replaceAll("ς", "σ");
}

/** 只切分命中的字面文本，不解释正则或 HTML。 */
export function splitByQuery(text: string, query: string): { text: string; hit: boolean }[] {
  const needle = searchText(query.trim());
  const lower = searchText(text);
  let index = needle ? lower.indexOf(needle) : -1;
  if (index === -1) return [{ text, hit: false }];
  const spans = lower.length === text.length ? undefined : originalCharacterSpans(text);
  const parts: { text: string; hit: boolean }[] = [];
  let end = 0;
  while (index !== -1) {
    const start = spans?.[index].start ?? index;
    const next = index + needle.length;
    if (start > end) parts.push({ text: text.slice(end, start), hit: false });
    end = spans?.[next - 1].end ?? next;
    parts.push({ text: text.slice(start, end), hit: true });
    index = lower.indexOf(needle, next);
  }
  if (end < text.length) parts.push({ text: text.slice(end), hit: false });
  return parts;
}
