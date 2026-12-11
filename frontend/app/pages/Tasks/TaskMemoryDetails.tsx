import { useEffect, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { useAccess } from "~/features/access/AccessProvider";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { useAppConfig } from "~/hooks/useAppConfig";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { errorUserMessage } from "~/lib/api-error";
import { taskCenterApi, type TaskCenterItem, type TaskMemoryTrace, type TaskMemoryTraceItem } from "~/lib/api/tasks";

const vectors: Record<string, string> = { upsert: "同步索引", delete: "移除索引", rebuild: "重建索引", unknown: "操作未记录" };
const revisions: Record<string, string> = { create: "新增", user_correct: "用户修改", user_forget: "用户遗忘", consolidate: "合并整理", update: "更新", supersede: "替代", invalidate: "失效", resolve: "解决" };
const states: Record<string, string> = { current: "当前生效", history: "历史记录", deleted: "已遗忘", unavailable: "无法定位" };

export function TaskMemoryDetails({ task, onLocate }: { task: TaskCenterItem; onLocate: (item: TaskMemoryTraceItem) => Promise<void> }) {
  const access = useAccess();
  const canRead = access.can("memories.view") || access.can("diary.view");
  const permissionScope = `${access.can("memories.view")}:${access.can("diary.view")}`;
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<{ permissions: string; trace: TaskMemoryTrace } | null>(null);
  const data = result?.permissions === permissionScope ? result.trace : null;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [retry, setRetry] = useState(0);
  const { backendPath } = useAppConfig();
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  useEffect(() => {
    if (!open || !task.role_id || !canRead) return;
    const controller = new AbortController();
    setLoading(true); setResult(null); setError("");
    taskCenterApi.fetchMemoryTrace(task.task_id, task.role_id, offset, { expectedSessionId: sessionId, signal: controller.signal }, backendPath)
      .then(trace => { if (!controller.signal.aborted) setResult({ permissions: permissionScope, trace }); })
      .catch(reason => { if (!controller.signal.aborted) setError(errorUserMessage(reason, "记忆记录读取失败，请重试")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, task.task_id, task.role_id, offset, backendPath, sessionId, retry, canRead, permissionScope]);
  async function locate(item: TaskMemoryTraceItem) {
    if (!item.locator || !access.canVisit(item.locator.destination) || locating) return;
    setLocating(true); setError("");
    try { await onLocate(item); setOpen(false); }
    catch (reason) { setError(errorUserMessage(reason, "无法定位这条记忆")); }
    finally { setLocating(false); }
  }
  if (!canRead) return null;
  return <>
    <T2Button variant="outline" size="sm" aria-haspopup="dialog" disabled={!task.role_id} onClick={() => { setOffset(0); setOpen(true); }}>查看处理记录</T2Button>
    <ThemedDialog open={open} title="记忆处理记录" size="wide" busy={locating} confirmLabel={locating ? "正在定位" : "关闭"} cancelLabel={null} onClose={() => setOpen(false)} onConfirm={() => setOpen(false)}>
      <p className="text-sm text-muted-foreground">以下为本次处理时的记忆版本。</p>
      {loading ? <p role="status" className="py-8">正在读取…</p> : null}
      {error ? <div role="alert"><p>{error}</p><T2Button variant="ghost" onClick={() => setRetry(value => value + 1)}>重试</T2Button></div> : null}
      {data && <>
        {data.unrecorded_items > 0 || data.identity_coverage === "unavailable" ? <p className="py-3 text-sm text-muted-foreground">这批任务有未保留关联身份的记录，无法还原对应记忆。</p> : null}
        <div className="divide-y divide-border">
          {data.items.map(item => item.unavailable_reason === "permission_denied"
            ? <article key={item.index} className="py-5 text-sm text-muted-foreground">无查看权限</article>
            : <article key={item.index} className="py-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3"><h4 className="min-w-0 break-words [overflow-wrap:anywhere] font-semibold">{item.after?.title || item.before?.title || `记忆 ${item.memory_id ?? "身份未保留"}`}</h4><span className="shrink-0 text-xs text-muted-foreground">{states[item.current_state]}</span></div>
            <p className="text-xs text-muted-foreground">{vectors[item.vector_operation] || vectors.unknown}{item.revision_operation ? ` · 关联正文版本：${revisions[item.revision_operation] || "其他修订"}` : ""}</p>
            {item.trace_status === "unavailable" ? <p>原文版本未保留，无法还原。</p> : <div className={`grid gap-4 ${item.before ? "sm:grid-cols-2" : ""}`}>
              <section><h5 className="text-xs text-muted-foreground mb-2">修订前</h5><p className="whitespace-pre-wrap break-words text-sm leading-7">{item.before?.content ?? (item.before_status === "not_applicable" ? "首次新增，无前一版本" : "前一版本未保留")}</p></section>
              <section><h5 className="text-xs text-muted-foreground mb-2">该次修订</h5><p className="whitespace-pre-wrap break-words text-sm leading-7">{item.after?.content ?? "原文未保留"}</p></section>
            </div>}
            {item.locator ? access.canVisit(item.locator.destination) && <T2Button variant="outline" size="sm" disabled={locating} onClick={() => void locate(item)}>{item.current_state === "current" ? "定位当前记忆" : "定位历史记录"}</T2Button> : <p className="text-xs text-muted-foreground">{item.current_reason === "lineage_not_current" ? "所属世界已切换，无法在当前页面定位" : "当前记录不可定位"}</p>}
          </article>)}
        </div>
        <nav aria-label="处理记录分页" className="flex items-center justify-between gap-3 mt-4"><T2Button variant="ghost" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - 50))}>上一批</T2Button><span className="text-xs">已保留 {data.recorded_items} 条</span><T2Button variant="ghost" disabled={!data.has_more || loading} onClick={() => setOffset(data.next_offset ?? offset)}>下一批</T2Button></nav>
      </>}
    </ThemedDialog>
  </>;
}
