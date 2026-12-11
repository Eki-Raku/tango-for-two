import { T2Disclosure } from "~/components/ui/t2-disclosure";
import { useCallback, useEffect, useRef, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { memoryApi, type MemoryProvenanceMessagePage, type MemoryProvenance, type MemoryRecord } from "~/lib/api/memory";
import { currentMemoryScopeKey } from "~/stores/memoryStore";
import { createProvenanceRequestGuard } from "./memoryProvenanceRequests";
import { formatDate, lifeSourceNotice } from "./memoryGraphCanvasShared";
import type { MemoryGraphCanvasViewScope } from "./MemoryGraphCanvas";
import { MemorySourceMaterials } from "./MemorySourceMaterials";
import { shouldReadMemoryMaterials } from "./memorySourceMaterialsModel";

type SourceFailure = "unavailable" | "changed" | "failed" | null;
const failureText = (failure: SourceFailure) => failure === "unavailable" ? "来源已不存在或不再允许查看。"
  : failure === "changed" ? "记忆记录已变化，请重新打开详情。" : "来源请求失败，可以重试。";

function SourceOriginalText({ content }: { content: string }) {
  const [open, setOpen] = useState(false);
  return <T2Disclosure className="mt-2" onToggle={event => setOpen(event.currentTarget.open)} label={open ? "收起原文" : "展开原文"}>
    <p className="mt-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{content || "这条消息没有正文。"}</p>
  </T2Disclosure>;
}

/** 消息仅在用户展开来源后读取；摘要契约和正文页保持各自的错误状态。 */
export function MemoryProvenancePanel({ scope }: { scope: MemoryGraphCanvasViewScope }) {
  const { selectedNode, provenance, provenanceOpen, busyAction, displayTimezone, loadProvenanceSelected, provenanceError } = scope;
  return <MemoryProvenanceSources record={selectedNode!.record} provenance={provenance} provenanceOpen={provenanceOpen}
    loadingSummary={busyAction === "provenance"} displayTimezone={displayTimezone} onToggle={loadProvenanceSelected} provenanceError={provenanceError} />;
}

type SourceProps = {
  record: MemoryRecord;
  provenance: MemoryProvenance | null;
  provenanceOpen: boolean;
  loadingSummary: boolean;
  displayTimezone: string;
  onToggle: () => void;
  provenanceError: "unavailable" | "failed" | null;
  backendPath?: string;
};

/** 两个记忆管理入口共用原话、时间、分页及迟到请求围栏。 */
export function MemoryProvenanceSources({ record, provenance, provenanceOpen, loadingSummary, displayTimezone, onToggle, provenanceError, backendPath }: SourceProps) {
  const roleId = record.role_id || 0;
  const [page, setPage] = useState<MemoryProvenanceMessagePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<SourceFailure>(null);
  const guard = useRef(createProvenanceRequestGuard());
  const abort = useRef<AbortController | null>(null);
  const key = JSON.stringify([backendPath, roleId, record.id, record.lineage_id, record.current_revision_id, provenanceOpen]);
  const latestKey = useRef(key);
  latestKey.current = key;
  const load = useCallback(async (previous: MemoryProvenanceMessagePage | null = null) => {
    if (!roleId || !provenanceOpen) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const scopeAtStart = currentMemoryScopeKey(roleId);
    const isCurrent = guard.current.begin(key + scopeAtStart, () => latestKey.current + currentMemoryScopeKey(roleId));
    setLoading(true); setFailure(null);
    try {
      const result = await memoryApi.getProvenanceMessages(record.id, roleId, {
        lineageId: record.lineage_id || "", revisionId: record.current_revision_id || "",
        afterId: previous?.next_after_id || undefined, snapshot: previous?.snapshot, signal: controller.signal,
      }, backendPath);
      if (!isCurrent()) return;
      setPage({ ...result, items: [...(previous?.items || []), ...result.items] });
    } catch (error) {
      if (!isCurrent() || controller.signal.aborted) return;
      const status = (error as { httpStatus?: number }).httpStatus;
      setFailure(status === 404 ? "unavailable" : status === 409 ? "changed" : "failed");
      if (status === 404 || status === 409) setPage(null);
    } finally { if (isCurrent()) setLoading(false); }
  }, [key, roleId, record.id, record.lineage_id, record.current_revision_id, provenanceOpen, backendPath]);
  const lifeNotice = lifeSourceNotice(record);
  useEffect(() => {
    const requestGuard = guard.current;
    setPage(null); setFailure(null); setLoading(false);
    if (provenanceOpen && provenance && (provenance.source_summary.conversation_sources.length > 0 || !lifeNotice)) void load();
    return () => { requestGuard.invalidate(); abort.current?.abort(); };
  }, [lifeNotice, load, provenanceOpen, provenance]);

  return <section className="mt-5 border-t border-[var(--t2-line)] pt-4" aria-label="记忆来源">
    <T2Button type="button" size="sm" variant="outline" onClick={onToggle}
      disabled={loadingSummary} aria-expanded={provenanceOpen} aria-controls="memory-provenance">
      {loadingSummary ? "读取来源中" : provenanceOpen ? "收起来源" : "查看来源"}
    </T2Button>
    {provenanceOpen ? <div id="memory-provenance" className="mt-3 text-sm leading-7">
      {provenance ? <>
        {provenance.source_summary.conversation_sources.length ? <p className="text-xs leading-6 text-muted-foreground">这里列出已登记的对话来源；较早的对话只有登记为来源时才会显示。</p> : null}
        {provenance.source_summary.conversation_sources.length ? <p>{provenance.source_summary.conversation_sources.length} 条来源消息</p> : null}
        {provenance.source_summary.memory_sources.length ? <p>{provenance.source_summary.memory_sources.length} 条已有记忆登记为规划或生成的资料来源。</p> : null}
        {page?.items.length ? <ol className="grid gap-3" aria-label="来源消息">
          {page.items.map((message) => <li key={message.id} className="min-w-0 border border-[var(--t2-line)] p-3">
            <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{message.speaker}</span>
              {message.timestamp === null ? <span>未记录时间</span> : <time dateTime={new Date(message.timestamp * 1000).toISOString()}>
                {formatDate(new Date(message.timestamp * 1000).toISOString(), displayTimezone)}
              </time>}
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{message.excerpt || "这条消息没有正文。"}</p>
            <SourceOriginalText content={message.content} />
          </li>)}
        </ol> : null}
        {page && !page.items.length ? <p role="status">{page.empty_reason === "unavailable_sources" ? "来源已不存在或不再允许查看。"
          : lifeSourceNotice(record) || "这条记忆没有登记对话来源。"}</p> : null}
        {!page && lifeSourceNotice(record) && !provenance.source_summary.conversation_sources.length ? <p role="status">{lifeSourceNotice(record)}</p> : null}
        {shouldReadMemoryMaterials(record, provenance, Boolean(lifeSourceNotice(record))) ?
          <MemorySourceMaterials record={record} backendPath={backendPath} displayTimezone={displayTimezone} /> : null}
        {loading ? <p role="status">读取来源消息中…</p> : null}
        {failure ? <p role="alert">{failureText(failure)}</p> : null}
        {failure === "failed" || (!failure && page?.has_more) ? <T2Button type="button" size="sm" variant="outline"
          className="mt-3" disabled={loading} onClick={() => void load(page)}>{failure ? "重试来源请求" : "加载更多来源"}</T2Button> : null}
        {!roleId ? <p role="alert">来源范围缺失，请重新打开记忆页面。</p> : null}
        {provenance.audits.length ? <ul className="mt-3 text-xs text-muted-foreground">
          {provenance.audits.slice(-3).map((audit, index) => <li key={`${audit.label}-${index}`} className="flex flex-wrap justify-between gap-x-3">
            <span>{audit.label}</span><time>{formatDate(audit.created_at, displayTimezone)}</time>
          </li>)}
        </ul> : null}
      </> : <p role="alert">{provenanceError === "unavailable" ? "来源已不存在或不再允许查看。" : "来源请求失败，可以重新打开详情后重试。"}</p>}
    </div> : null}
  </section>;
}
