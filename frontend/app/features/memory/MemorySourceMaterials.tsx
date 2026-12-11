import { T2Disclosure } from "~/components/ui/t2-disclosure";
import { useCallback, useEffect, useRef, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { useAccess } from "~/features/access/AccessProvider";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { memoryApi, type MemoryRecord, type MemorySourceMaterialPage } from "~/lib/api/memory";
import { useChatStore } from "~/stores/chatStore";
import { currentMemoryScopeKey } from "~/stores/memoryStore";
import { createProvenanceRequestGuard } from "./memoryProvenanceRequests";
import { formatDate } from "./memoryGraphCanvasShared";
import { emptyMemoryMaterialsText, memoryMaterialDate, unavailableMemoryMaterialText } from "./memorySourceMaterialsModel";

type Failure = "failed" | "unavailable" | "changed" | null;
type Props = { record: MemoryRecord; backendPath?: string; displayTimezone: string };

/** 只读一层冻结资料；不沿来源记忆追聊天或再展开其来源。 */
export function MemorySourceMaterials({ record, backendPath, displayTimezone }: Props) {
  const { can } = useAccess();
  const permissionScope = `${can("memories.view")}:${can("diary.view")}`;
  const roleId = record.role_id || 0;
  const owner = useUiRequestOwner(roleId, backendPath);
  useChatStore(state => state.conversationScopeByRoleId[roleId]?.lineageId || "");
  const key = JSON.stringify([backendPath, currentMemoryScopeKey(roleId), roleId, record.id, record.lineage_id, record.current_revision_id, permissionScope]);
  const latestKey = useRef(key); latestKey.current = key;
  const guard = useRef(createProvenanceRequestGuard());
  const abort = useRef<AbortController | null>(null);
  const [read, setRead] = useState<{ key: string; owner: typeof owner; page: MemorySourceMaterialPage | null; loading: boolean; failure: Failure } | null>(null);
  const current = read?.key === key && read.owner === owner ? read : null;
  const load = useCallback(async (previous: MemorySourceMaterialPage | null = null) => {
    if (!roleId) return;
    abort.current?.abort();
    const controller = new AbortController(); abort.current = controller;
    const ownerCurrent = owner();
    const scopeAtStart = currentMemoryScopeKey(roleId);
    const requestCurrent = guard.current.begin(key + scopeAtStart, () => latestKey.current + currentMemoryScopeKey(roleId));
    const isCurrent = () => !controller.signal.aborted && ownerCurrent() && requestCurrent();
    setRead({ key, owner, page: previous, loading: true, failure: null });
    try {
      const result = await memoryApi.getProvenanceMemories(record.id, roleId, { lineageId: record.lineage_id || "",
        revisionId: record.current_revision_id || "", afterIndex: previous?.next_after_index ?? 0,
        snapshot: previous?.snapshot, signal: controller.signal }, backendPath);
      if (!isCurrent()) return;
      setRead({ key, owner, page: { ...result, items: [...(previous?.items || []), ...result.items] }, loading: false, failure: null });
    } catch (error) {
      if (!isCurrent()) return;
      const status = (error as { httpStatus?: number }).httpStatus;
      const failure = status === 404 ? "unavailable" : status === 409 ? "changed" : "failed";
      setRead({ key, owner, page: failure === "failed" ? previous : null, loading: false, failure });
    }
  }, [key, owner, roleId, record.id, record.lineage_id, record.current_revision_id, backendPath]);
  useEffect(() => {
    const requestGuard = guard.current;
    void load();
    return () => { requestGuard.invalidate(); abort.current?.abort(); };
  }, [load]);

  const page = current?.page;
  const failure = current?.failure;
  const loading = Boolean(roleId && (!current || current.loading));
  return <section className="mt-4 border-t border-[var(--t2-line)] pt-3" aria-label="来源记忆资料" aria-busy={loading}>
    <h4 className="font-medium">来源记忆资料</h4>
    <p className="mt-1 text-xs leading-6 text-muted-foreground">以下是当时提供给规划或生成的已有记忆资料，不代表模型逐条采用，也不是原始对话。</p>
    {page?.items.length ? <ol className="mt-3 grid gap-3" aria-label="已有记忆资料">
      {page.items.map(material => <li key={material.source_index} className="min-w-0 border border-[var(--t2-line)] p-3">
        {material.status === "available" ? <>
          <div className="flex flex-wrap justify-between gap-x-3">
            <h5 className="break-words font-medium [overflow-wrap:anywhere]">{material.title || "未命名记忆"}</h5>
            <time className="text-xs text-muted-foreground">{formatDate(memoryMaterialDate(material.occurred_at), displayTimezone)}</time>
          </div>
          <p className="mt-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{material.excerpt || "这条记忆没有摘录。"}</p>
          <T2Disclosure className="mt-2" label={"展开记忆正文"}>
            <p className="mt-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{material.content || "这条记忆没有正文。"}</p>
          </T2Disclosure>
        </> : <p role="status">{unavailableMemoryMaterialText(material.reason)}</p>}
      </li>)}
    </ol> : page ? <p className="mt-3" role="status">{emptyMemoryMaterialsText(page.empty_reason)}</p> : null}
    {loading ? <p className="mt-3" role="status">读取来源记忆资料中…</p> : null}
    {failure ? <p className="mt-3" role="alert">{failure === "unavailable" ? "记忆已不存在或不再允许查看。"
      : failure === "changed" ? "记忆或可查看的来源已变化，请重新打开详情。" : "来源记忆资料请求失败，可以重试。"}</p> : null}
    {failure === "failed" || (!failure && page?.has_more) ? <T2Button type="button" size="sm" variant="outline" className="mt-3"
      disabled={loading} onClick={() => void load(page || null)}>{failure ? "重试来源记忆请求" : "加载更多来源记忆"}</T2Button> : null}
    {!roleId ? <p className="mt-3" role="alert">来源范围缺失，请重新打开记忆页面。</p> : null}
  </section>;
}
