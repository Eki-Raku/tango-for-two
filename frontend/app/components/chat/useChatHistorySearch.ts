import { useCallback, useEffect, useRef, useState } from "react";
import { chatApi, type ChatHistorySearchFilters, type HistoryMessage } from "~/lib/api/chat";
import { errorUserMessage } from "~/lib/api-error";

const PAGE_SIZE = 30;

/** 管理聊天内查找的只读结果；条件变化和离开时取消旧请求，迟到响应不写回。 */
export function useChatHistorySearch(roleId: number, backendPath: string | undefined, sessionId: string,
  query: string, filters: ChatHistorySearchFilters) {
  const keyword = query.trim();
  const key = JSON.stringify([keyword, filters]);
  const enabled = Boolean(keyword || filters.message_types?.length || filters.sender || filters.date_from || filters.date_to);
  const [page, setPage] = useState<{ key: string; items: HistoryMessage[]; more: boolean; total: number; upper: number; next: number | null } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const searchControl = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const requestRef = useRef(0);

  const load = useCallback(async (beforeId: number | undefined, upperBound: number | undefined, request: number, controller: AbortController) => {
    busy.current = true; setLoading(true); setError("");
    try {
      const result = await chatApi.searchHistoryPage(roleId, keyword, backendPath,
        { expectedSessionId: sessionId, signal: controller.signal }, { ...filters, before_id: beforeId, limit: PAGE_SIZE, upper_bound_id: upperBound });
      if (controller.signal.aborted || request !== requestRef.current) return;
      setPage(current => ({ key, items: beforeId && current?.key === key ? [...current.items, ...result.items] : result.items,
        more: result.next_before_id !== null, total: result.total, upper: result.upper_bound_id, next: result.next_before_id }));
    } catch (reason) {
      if (!controller.signal.aborted && request === requestRef.current) setError(errorUserMessage(reason, "聊天记录读取失败"));
    } finally {
      if (!controller.signal.aborted && request === requestRef.current) { busy.current = false; setLoading(false); }
    }
  }, [roleId, keyword, backendPath, sessionId, filters, key]);

  useEffect(() => {
    const request = ++requestRef.current;
    const controller = new AbortController();
    searchControl.current = controller;
    setError("");
    busy.current = enabled; setLoading(enabled);
    if (!enabled || !sessionId) { setPage(null); setLoading(false); return () => controller.abort(); }
    const timer = window.setTimeout(() => { void load(undefined, undefined, request, controller); }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // key 包含全部条件；同一条件内的分页复用当前请求身份。
  }, [load, sessionId, revision, enabled]);

  const current = page?.key === key ? page : null;
  const loadMore = () => {
    const controller = searchControl.current;
    if (!current?.more || busy.current || !controller || controller.signal.aborted) return;
    void load(current.next ?? undefined, current.next ? current.upper : undefined, requestRef.current, controller);
  };
  return { key, enabled, total: current?.total ?? 0, items: current?.items ?? null, more: current?.more ?? false, loading, error, loadMore,
    retry: () => current?.items.length && current.more ? loadMore() : setRevision(value => value + 1) };
}
