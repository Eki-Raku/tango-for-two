import { useT2Notice } from "~/hooks/useT2Notice";
import { T2Toast } from "~/components/ui/t2-toast";
import { errorUserMessage } from "~/lib/api-error";
import { CalendarDays, ChevronDown, ChevronUp, List, ListFilter, Loader2, Search, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { T2Popover, T2PopoverContent, T2PopoverDescription, T2PopoverTitle, T2PopoverTrigger } from "~/components/ui/t2-popover";
import { T2Button } from "~/components/ui/t2-button";
import type { ChatHistorySearchFilters, ChatSearchMessageType } from "~/lib/api/chat";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { ChatSearchCalendar } from "./ChatSearchCalendar";
import { ChatSearchResults } from "./ChatSearchResults";
import { useChatSearchMode } from "./chatSearchMode";
import { useChatHistorySearch } from "./useChatHistorySearch";

const TYPES: [ChatSearchMessageType, string][] = [["text", "文字"], ["action", "动作"], ["scene", "场景"], ["sticker", "表情"]];

/** 悬浮搜索框与底部逐条导航共享条件，不改变实时聊天或已读状态。 */
export function ChatSearchBar({ roleId, roleName, backendPath, displayTimezone, onLocate, onCancelLocate, hasMessages }: {
  roleId: number; roleName: string; backendPath?: string; displayTimezone?: string;
  onLocate: (id: number) => Promise<void>; onCancelLocate?: () => void; hasMessages?: boolean;
}) {
  const { notice, showError, clearNotice } = useT2Notice();
  const sessionId = useAuthStore(selectCurrentAuthSessionId) ?? "";
  const close = useChatSearchMode(state => state.close);
  const setHighlight = useChatSearchMode(state => state.setHighlight);
  const [query, setQuery] = useState("");
  const queryInput = useRef<HTMLInputElement>(null);
  const [filters, setFilters] = useState<ChatHistorySearchFilters>({});
  const [index, setIndex] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [dayLocated, setDayLocated] = useState(false);
  const search = useChatHistorySearch(roleId, backendPath, sessionId, query, filters);
  const items = search.items ?? [];
  useEffect(() => { if (search.error) showError(search.error); }, [search.error, showError]);
  const jumpedKey = useRef("");
  const pendingOlder = useRef<string | null>(null);
  const locateRef = useRef(onLocate);
  locateRef.current = onLocate;

  const go = (next: number) => {
    const target = items[next];
    if (!target) return;
    setIndex(next); setDayLocated(false);
    setHighlight(query.trim(), target.id);
    void locateRef.current(target.id).catch(reason => showError(errorUserMessage(reason, "无法定位这条记录")));
  };
  const resetSearch = useEffectEvent(() => {
    pendingOlder.current = null; jumpedKey.current = ""; setIndex(0); setDayLocated(false);
    onCancelLocate?.(); setHighlight(query.trim(), null);
  });
  useEffect(() => { resetSearch(); }, [search.key]);
  useEffect(() => {
    if (search.items === null || jumpedKey.current === search.key) return;
    jumpedKey.current = search.key;
    if (search.items.length) {
      setIndex(0); setHighlight(query.trim(), search.items[0].id);
      void locateRef.current(search.items[0].id).catch(reason => showError(errorUserMessage(reason, "无法定位这条记录")));
    }
  }, [query, search.key, search.items, setHighlight, showError]);
  const revealOlderResult = useEffectEvent(() => {
    if (pendingOlder.current === search.key && items.length > index + 1) {
      pendingOlder.current = null; go(index + 1);
    }
    if (search.error || !search.more) pendingOlder.current = null;
  });
  useEffect(() => { revealOlderResult(); }, [items.length, search.error, search.more]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || calendarOpen || filterOpen) return;
      if (listOpen) setListOpen(false); else close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [calendarOpen, filterOpen, listOpen, close]);

  const older = () => {
    if (dayLocated && items.length) go(index);
    else if (index + 1 < items.length) go(index + 1);
    else if (search.more && !search.loading) { pendingOlder.current = search.key; search.loadMore(); }
  };
  const toggleType = (type: ChatSearchMessageType) => setFilters(current => ({ ...current,
    message_types: current.message_types?.includes(type) ? current.message_types.filter(item => item !== type) : [...current.message_types ?? [], type] }));
  const filterCount = (filters.message_types?.length ?? 0) + (filters.sender ? 1 : 0);
  const status = search.error ? "读取失败" : dayLocated ? "按日期定位"
    : !search.enabled ? (hasMessages === false ? "暂无聊天记录" : "聊天记录")
    : search.loading && search.items === null ? "查找中"
    : items.length === 0 ? "无匹配结果" : `第 ${index + 1} / 共 ${search.total} 条`;
  return <>
    <T2Toast message={notice?.message || ""} tone={notice?.tone} onDismiss={clearNotice} />
    <div className="chat-search-top" role="search" aria-label="在这段聊天里查找">
      <div className="chat-search-field">
        <Search className="size-4" aria-hidden="true" />
        <input ref={queryInput} autoFocus maxLength={100} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            // 与 Telegram 电脑版一致：Enter 往更早，Shift+Enter 往更近。
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (event.shiftKey) { if (index > 0) go(index - 1); } else older();
          }}
          placeholder={`在和${roleName || "TA"}的聊天中搜索`} aria-label="聊天记录关键字" />
        {query && <button type="button" className="chat-search-clear" aria-label="清空关键字" onClick={() => setQuery("")}><X className="size-3.5" aria-hidden="true" /></button>}
      </div>
      <T2Button variant="ghost" size="icon" className="chat-search-round" aria-label="退出查找" onClick={close}><X aria-hidden="true" /></T2Button>
    </div>

    {listOpen && search.enabled && items.length > 0 && <ChatSearchResults items={items} query={query} roleName={roleName}
      displayTimezone={displayTimezone} currentIndex={index} more={search.more} loading={search.loading}
      onPick={next => { setListOpen(false); go(next); }} onLoadMore={search.loadMore} />}
    <div className="chat-search-toolbar" role="toolbar" aria-label="查找工具">
      <T2Button variant="ghost" size="icon" aria-label="按日期跳转" onClick={() => setCalendarOpen(true)}><CalendarDays aria-hidden="true" /></T2Button>
      <T2Popover open={filterOpen} onOpenChange={setFilterOpen}>
        <T2PopoverTrigger asChild>
          <T2Button variant="ghost" size="icon" aria-label={filterCount ? `筛选，已选 ${filterCount} 项` : "筛选"} data-active={filterCount > 0 || undefined} className="chat-search-filter">
            <ListFilter aria-hidden="true" />{filterCount > 0 && <span className="chat-search-filter-dot" aria-hidden="true" />}
          </T2Button>
        </T2PopoverTrigger>
        <T2PopoverContent side="top" align="start" className="chat-search-filter-panel">
          <T2PopoverTitle>找哪一类</T2PopoverTitle>
          <T2PopoverDescription className="sr-only">可以多选，和关键字一起生效。</T2PopoverDescription>
          <div className="chat-search-chips" role="group" aria-label="消息类型">
            {TYPES.map(([type, label]) => <button key={type} type="button" aria-pressed={filters.message_types?.includes(type) ?? false} onClick={() => toggleType(type)}>{label}</button>)}
          </div>
          <div className="chat-search-chips" role="group" aria-label="谁说的">
            {([["user", "我说的"], ["assistant", `${roleName || "TA"}说的`]] as const).map(([sender, label]) => <button key={sender} type="button" aria-pressed={filters.sender === sender}
              onClick={() => setFilters(current => ({ ...current, sender: current.sender === sender ? undefined : sender }))}>{label}</button>)}
          </div>
          {filterCount > 0 && <T2Button variant="link" className="min-h-11 w-fit px-0" onClick={() => setFilters({})}>清除筛选</T2Button>}
        </T2PopoverContent>
      </T2Popover>
      <p className="chat-search-status" role="status" aria-live="polite">
        {search.loading ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}{search.error ? <T2Button variant="ghost" size="sm" onClick={() => {
          queryInput.current?.focus();
          search.retry();
        }}>重试</T2Button> : status}
      </p>
      <T2Button variant="ghost" size="icon" aria-label="列表查看结果" aria-pressed={listOpen} disabled={!items.length} onClick={() => setListOpen(open => !open)}><List aria-hidden="true" /></T2Button>
      <T2Button variant="ghost" size="icon" aria-label="更早的一条" disabled={search.loading || !(index + 1 < items.length || search.more || dayLocated && items.length)} onClick={older}><ChevronUp aria-hidden="true" /></T2Button>
      <T2Button variant="ghost" size="icon" aria-label="更近的一条" disabled={index === 0 || !items.length} onClick={() => go(index - 1)}><ChevronDown aria-hidden="true" /></T2Button>
    </div>
    <ChatSearchCalendar open={calendarOpen} onOpenChange={setCalendarOpen} roleId={roleId} backendPath={backendPath}
      sessionId={sessionId} displayTimezone={displayTimezone} onPick={async id => {
        pendingOlder.current = null; setListOpen(false); setDayLocated(true); setHighlight(query.trim(), id);
        await locateRef.current(id);
      }} />
  </>;
}
