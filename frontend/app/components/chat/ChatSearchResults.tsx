import type { HistoryMessage } from "~/lib/api/chat";
import { T2Button } from "~/components/ui/t2-button";
import { Highlighted } from "./ChatSearchHighlight";
import { formatDateHeading, historyDateKey } from "./chatHistorySearchModel";
import { formatMessageTime } from "./messageTimeGrouping";

/** 命中列表：按显示日期分组，点一条回到聊天里的那句话；滚到底继续往前翻。 */
export function ChatSearchResults({ items, query, roleName, displayTimezone, currentIndex, more, loading, onPick, onLoadMore }: {
  items: HistoryMessage[]; query: string; roleName: string; displayTimezone?: string; currentIndex: number;
  more: boolean; loading: boolean; onPick: (index: number) => void; onLoadMore: () => void;
}) {
  let previous = "";
  return <div className="chat-search-results soft-scrollbar" aria-label="找到的聊天记录" onScroll={event => {
    const element = event.currentTarget;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 24) onLoadMore();
  }}>
    <ul>{items.map((item, index) => {
      const date = historyDateKey(item.timestamp, displayTimezone);
      const heading = date !== previous; previous = date;
      return <li key={item.id}>
        {heading && <h3>{formatDateHeading(date)}</h3>}
        <T2Button variant="ghost" size={null} aria-current={index === currentIndex || undefined} onClick={() => onPick(index)}
          className="chat-search-result h-auto min-h-14 w-full flex-col items-stretch gap-1 whitespace-normal px-3 py-2.5 text-left">
          <span className="flex items-baseline justify-between gap-3 text-xs text-[var(--t2-ink-2)]">
            <span className="font-medium text-[var(--t2-ink)]">{item.role === "user" ? "你" : roleName || "TA"}</span>
            <span className="shrink-0">{formatMessageTime(item.timestamp, displayTimezone)}</span>
          </span>
          <span className="line-clamp-2 break-words text-sm leading-6">
            <Highlighted text={item.message || (item.sticker_metadata?.media_kind === "photo" ? "照片" : item.sticker_metadata?.label || "一个表情")} query={query} />
          </span>
        </T2Button>
      </li>;
    })}</ul>
    {more && <T2Button variant="ghost" className="mx-auto mt-2 flex min-h-11" disabled={loading} onClick={onLoadMore}>{loading ? "加载中" : "加载更多"}</T2Button>}
  </div>;
}
