import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Search, X } from "lucide-react";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { memoryKindLabel, memoryTagLabel } from "./memoryGraphCanvasShared";
import type { MemoryGraphCanvasViewScope } from "./MemoryGraphCanvas";

/** 原生按钮列表保留 Tab；方向键定位、完整标题换行与列表滚动相互独立。 */
export function MemoryGraphSearch({ scope }: { scope: MemoryGraphCanvasViewScope }) {
  const { query, setQuery, searchResults, focusNode } = scope;
  const [searchOpen, setSearchOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [maxHeight, setMaxHeight] = useState<number>();
  useLayoutEffect(() => {
    const list = listRef.current, stage = scope.stageRef.current;
    if (!list || !stage) return;
    const available = stage.getBoundingClientRect().bottom - list.getBoundingClientRect().top - 12;
    setMaxHeight(Math.max(48, Math.min(available, scope.typography.fontSize * 24)));
  }, [query, scope.stageRef, scope.size, scope.typography, searchResults.length]);
  const move = (index: number) => {
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("[data-memory-search-result]");
    if (!buttons?.length) return;
    const button = buttons[(index + buttons.length) % buttons.length];
    button.focus({ preventScroll: true });
    const list = listRef.current!;
    const itemBox = button.getBoundingClientRect(), listBox = list.getBoundingClientRect();
    if (itemBox.height > listBox.height || itemBox.top < listBox.top) list.scrollTop += itemBox.top - listBox.top;
    else if (itemBox.bottom > listBox.bottom) list.scrollTop += itemBox.bottom - listBox.bottom;
  };
  const keys = (event: KeyboardEvent, index = -1) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") { event.preventDefault(); setQuery(""); inputRef.current?.focus(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); move(index + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); move(index < 0 ? -1 : index - 1); }
    else if (index >= 0 && event.key === "Home") { event.preventDefault(); move(0); }
    else if (index >= 0 && event.key === "End") { event.preventDefault(); move(searchResults.length - 1); }
    else if (index < 0 && event.key === "Enter" && searchResults.length) { event.preventDefault(); move(0); }
  };
  return <div className="memory-graph-search" data-open={searchOpen || Boolean(query.trim())}>
    <T2Button type="button" variant="ghost" size="icon" className="memory-search-toggle"
      aria-label={searchOpen || query.trim() ? "收起搜索" : "搜索记忆"} aria-expanded={searchOpen || Boolean(query.trim())}
      onClick={() => { if (searchOpen || query.trim()) { setSearchOpen(false); setQuery(""); }
        else { setSearchOpen(true); requestAnimationFrame(() => inputRef.current?.focus()); } }}>
      {searchOpen || query.trim() ? <X className="size-4" /> : <Search className="size-4" />}
    </T2Button>
    <label className="memory-search-field">
      <Search aria-hidden="true" className="size-4 shrink-0" />
      <T2Input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => keys(event)}
        placeholder="搜索记忆、标签、话题" aria-label="搜索记忆" aria-controls={query.trim() ? "memory-search-results" : undefined}
        className="h-auto min-w-0 border-0 bg-transparent px-0 text-foreground shadow-none focus-visible:bg-transparent" />
    </label>
    {query.trim() ? <div className="memory-search-results">
      <p className="px-3 pb-1 text-xs text-muted-foreground" role="status">{searchResults.length ? `${searchResults.length} 条匹配记忆` : "没有匹配的记忆。"}</p>
      <div ref={listRef} id="memory-search-results" aria-label="记忆搜索结果" tabIndex={0} style={{ maxHeight }}
        className="soft-scrollbar grid max-h-[min(52dvh,24rem)] gap-1.5 overflow-y-auto overscroll-contain">
        {searchResults.map((node, index) => <T2Button key={node.id} data-memory-search-result type="button" variant="ghost" aria-label={`聚焦并打开记忆：${node.label}`}
          onClick={() => focusNode(node)} onKeyDown={(event) => keys(event, index)}
          className="grid h-auto w-full grid-cols-[auto_1fr] items-start gap-2 whitespace-normal px-3 py-2 text-left text-sm leading-6">
          <span aria-hidden="true" className={`mt-2 size-2 ${node.kind === "long_term" ? "bg-[var(--t2-ink)]" : "border border-[var(--t2-ink)]"}`} />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            <span className="block text-foreground">{node.label}</span>
            <span className="block text-xs text-muted-foreground">{memoryKindLabel(node.kind)}{node.tags.length ? ` · ${node.tags.slice(0, 3).map(memoryTagLabel).join(" / ")}` : ""}</span>
          </span>
        </T2Button>)}
      </div>
    </div> : null}
  </div>;
}
