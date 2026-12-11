import { SceneReady } from "~/components/transition/SceneCut";
import { useCallback, useEffect, useRef, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { EmptyStateIllustration } from "~/components/illustrations/EmptyState";
import { T2Pagination } from "~/components/ui/t2-pagination";
import { useAccess } from "~/features/access/AccessProvider";
import { memoryApi, type MemoryAction, type MemoryHistoryPage, type MemoryRecord } from "~/lib/api";
import { errorUserMessage } from "~/lib/api-error";
import { formatDate } from "./memoryGraphCanvasShared";
import { memoryHistoryLabel, memoryHistoryNotice, reversibleHistoryAction } from "./memoryHistoryPresentation";

type Props = {
  roleId: number;
  readOnly?: boolean;
  locatedRecord?: MemoryRecord | null;
  displayTimezone: string;
  onSetMemoryAction: (id: number, action: MemoryAction, enabled: boolean) => Promise<unknown>;
};

export function MemoryHistoryPanel({ roleId, readOnly = false, displayTimezone, onSetMemoryAction, locatedRecord }: Props) {
  const { can } = useAccess();
  const locatedRef = useRef<HTMLElement | null>(null);
  useEffect(() => { locatedRef.current?.focus({ preventScroll: true }); }, [locatedRecord?.id]);
  const [page, setPage] = useState<MemoryHistoryPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const requestId = useRef(0);
  const currentOffset = useRef(offset);
  currentOffset.current = offset;
  const activeControl = useRef<number | null>(null);
  const goToPage = (nextOffset: number) => {
    currentOffset.current = nextOffset;
    setOffset(nextOffset);
  };
  const activeRole = useRef(roleId);
  activeRole.current = roleId;

  const load = useCallback(async (pageOffset: number) => {
    if (currentOffset.current !== pageOffset) return;
    const currentRequest = ++requestId.current;
    setLoading(true);
    setPage(null);
    setError("");
    try {
      const result = await memoryApi.fetchHistory(roleId, pageOffset);
      if (requestId.current !== currentRequest || activeRole.current !== roleId || currentOffset.current !== pageOffset) return;
      if (result.offset !== pageOffset) throw new Error("memory_history_page_mismatch");
      if (result.items.length === 0 && pageOffset > 0 && result.history_count > 0) {
        goToPage(Math.floor((result.history_count - 1) / result.limit) * result.limit);
        return;
      }
      setPage(result);
    } catch (failure) {
      if (requestId.current === currentRequest && activeRole.current === roleId && currentOffset.current === pageOffset) {
        setError(errorUserMessage(failure, "历史记录加载失败，请重试。"));
      }
    } finally {
      if (requestId.current === currentRequest && activeRole.current === roleId && currentOffset.current === pageOffset) setLoading(false);
    }
  }, [roleId]);

  useEffect(() => {
    activeRole.current = roleId;
    void load(offset);
    return () => { requestId.current += 1; activeRole.current = 0; };
  }, [load, offset, roleId]);

  const undoControl = async (record: MemoryRecord) => {
    const control = reversibleHistoryAction(record);
    if (readOnly || !control || activeControl.current !== null) return;
    activeControl.current = record.id;
    const operationRole = roleId;
    setBusyId(record.id);
    try {
      await onSetMemoryAction(record.id, control.action, false);
      if (activeRole.current === operationRole) await load(currentOffset.current);
    } catch (failure) {
      if (activeRole.current === operationRole) setError(errorUserMessage(failure, "更新记录状态失败。"));
    } finally {
      activeControl.current = null;
      if (activeRole.current === operationRole) setBusyId(null);
    }
  };

  const locatedControl = locatedRecord ? reversibleHistoryAction(locatedRecord) : null;
  return (
    <section aria-label="历史记录" aria-busy={loading || busyId !== null} className="min-h-0 flex-1 overflow-y-auto border border-border/60 bg-background/70 p-4 sm:p-6">
      <SceneReady state={page ? "ready" : error ? "error" : "pending"} />
      <p className="mb-4 text-sm leading-6 text-muted-foreground">
        保留已暂停、已过期、已遗忘等记录，具体原因和使用状态见每条说明。查看记录不会改变使用状态。
      </p>
      {locatedRecord?.presentation?.view === "history" ? <article tabIndex={-1} aria-label="已定位的历史记忆" className="mb-5 rounded-[8px] border-2 border-[var(--t2-accent)] p-4" ref={locatedRef}>
        <div className="flex justify-between gap-3"><h3 className="font-semibold">{locatedRecord.title || "已定位记忆"}</h3><span className="shrink-0 whitespace-nowrap text-xs">{memoryHistoryLabel(locatedRecord)}</span></div>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-7">{locatedRecord.content}</p>
        <p className="mt-3 text-xs leading-6 text-muted-foreground">{memoryHistoryNotice(locatedRecord)}</p>
        {locatedControl && !readOnly && can("memories.manage") ? <T2Button type="button" variant="ghost" className="mt-2" disabled={busyId !== null} onClick={() => void undoControl(locatedRecord)}>{busyId === locatedRecord.id ? "正在更新…" : locatedControl.label}</T2Button> : null}
      </article> : null}
      {error ? (
        <div role="alert" className="mb-4 text-sm">
          <p>{error}</p>
          <T2Button type="button" variant="ghost" disabled={loading} onClick={() => void load(offset)}>重试</T2Button>
        </div>
      ) : null}
      {busyId !== null ? <p role="status" className="mb-3 text-sm text-muted-foreground">正在更新记录状态…</p> : null}
      {loading ? <p role="status" className="py-8 text-center text-sm text-muted-foreground">正在读取历史记录…</p> : null}
      {!loading && !error && page?.items.length === 0 ? (
        <div className="flex flex-col items-center py-12 text-center">
          <EmptyStateIllustration type="empty-memory" width={212} className="mb-3" />
          <h2 className="font-display text-lg">还没有历史记录</h2>
          <p className="mt-2 text-sm text-muted-foreground">记忆到期或由你停用后，会在这里保留可查看的记录。</p>
        </div>
      ) : null}
      {!loading && !error && page ? (
        <>
          <p className="mb-3 text-xs text-muted-foreground" role="status">
            共 {page.history_count} 条，当前显示 {page.items.length} 条
          </p>
          <ul className="grid gap-3">
            {page.items.filter(record => record.id !== locatedRecord?.id).map((record) => {
              const control = reversibleHistoryAction(record);
              return (
                <li key={record.id} className="rounded-[4px] border border-border/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium">{record.summary || record.title || "未命名记忆"}</h3>
                    <span className="rounded-[4px] bg-muted px-2.5 py-1 text-xs">{memoryHistoryLabel(record)}</span>
                  </div>
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-7">{record.content || "没有保留的正文。"}</p>
                  <p className="mt-3 text-xs leading-6 text-muted-foreground">{memoryHistoryNotice(record)}</p>
                  <p className="mt-2 text-xs text-muted-foreground">记录更新：{formatDate(record.updated_at || record.created_at, displayTimezone)}</p>
                  {control && !readOnly && can("memories.manage") ? <T2Button type="button" variant="ghost" className="mt-2" disabled={busyId !== null} onClick={() => void undoControl(record)}>
                    {busyId === record.id ? "正在更新…" : control.label}
                  </T2Button> : null}
                </li>
              );
            })}
          </ul>
          <T2Pagination
            ariaLabel="历史记录分页"
            className="mt-5"
            page={Math.floor(offset / page.limit) + 1}
            total={page.history_count}
            pageSize={page.limit}
            disabled={loading || busyId !== null}
            hideOnSinglePage
            onPageChange={nextPage => goToPage((nextPage - 1) * page.limit)}
          />
        </>
      ) : null}
    </section>
  );
}
