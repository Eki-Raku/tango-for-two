import { T2Label } from "~/components/ui/t2-label";
import { T2Switch } from "~/components/ui/t2-switch";
import { AccessActions } from "~/features/access/AccessActions";
import { useAccess } from "~/features/access/AccessProvider";
import { T2ContextPanel } from "~/components/ui/t2-context-panel";
import { MemoryProvenancePanel } from "./MemoryProvenancePanel";
import { useRef } from "react";
import { Pencil, Trash2, X } from "lucide-react";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "~/components/ui/sheet";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { Slider } from "~/components/ui/slider";
import { Textarea } from "~/components/ui/textarea";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import type { MemoryGraphCanvasViewScope } from "./MemoryGraphCanvas";
import { formatDate, memoryDisplayTitle, lifeResultLabel, memoryKindLabel, memoryTagLabel } from "./memoryGraphCanvasShared";
import { isSystemMemoryTag } from "./memoryTagPresentation";
import { useMemoryGraphFocus } from "./useMemoryGraphFocus";
import { useUnsavedChanges } from "~/components/transition/UnsavedChangesProvider";

/** 详情独立于画布锚点；头尾常驻，正文和辅助操作在中间滚动。 */
export function MemoryDetailSheet({ scope }: { scope: MemoryGraphCanvasViewScope }) {
  const { can } = useAccess();
  const { readOnly, selectedId, selectedNode, selectedMetadata, stageRef, popoverRef, detailTriggerRef,
    editing, setEditing, summaryDraft, setSummaryDraft, contentDraft, setContentDraft,
    tagsDraft, setTagsDraft, importanceDraft, setImportanceDraft, busyAction,
    displayTimezone, detailOpen, setDetailOpen, updateSelected,
    setMemoryActionSelected, forgetConfirmOpen, setForgetConfirmOpen, forgetSelected } = scope;
  const { guardAction } = useUnsavedChanges();
  const shared = selectedNode?.record.metadata?.shared === true;
  const canOperateMemory = shared ? (can("memories.manage") && can("roles.manage")) : can("memories.manage");
  const factKind = selectedNode?.record.metadata?.fact_kind;
  const factKindLabels: Record<string, string> = { chat: "对话记忆", life: "生活经历", seed: "初始记忆" };
  const factKindLabel = typeof factKind === "string" ? factKindLabels[factKind] : undefined;
  const localDay = typeof selectedNode?.record.metadata?.local_day === "string"
    ? selectedNode.record.metadata.local_day
    : "";
  const isCorrected = selectedNode?.record.presentation?.correction_authority_active === true;
  const initialTags = selectedNode
    ? selectedNode.tags.filter(tag => !isSystemMemoryTag(tag)).join("，")
    : "";
  const editingDirty = Boolean(
    editing && selectedNode && (
      shared
        ? contentDraft !== (selectedNode.record.content || "")
        : (
          summaryDraft !== (selectedNode.record.summary || selectedNode.record.title || "")
          || contentDraft !== (selectedNode.record.content || "")
          || tagsDraft !== initialTags
          || importanceDraft !== Math.round(selectedNode.importance * 100)
        )
    ),
  );
  const summaryChanged = summaryDraft !== (selectedNode?.record.summary || selectedNode?.record.title || "");
  const invalidSummary = !shared && summaryChanged && (!summaryDraft.trim() || Array.from(summaryDraft.trim()).length > 40);
  const lastSelectedId = useRef(selectedId);
  if (selectedId !== null) lastSelectedId.current = selectedId;
  useMemoryGraphFocus({ selectedId, editing, visible: detailOpen && Boolean(selectedNode), stageRef, popoverRef, restoreOnClose: false });

  function restoreTrigger() {
    const stage = stageRef.current;
    if (!stage) return; // 已切角色/世界时不能把焦点送回旧画布。
    const trigger = detailTriggerRef.current;
    const node = stage.querySelector<SVGGElement>(`[data-node-id="${lastSelectedId.current}"]`);
    scope.focusWithoutPanning(trigger?.isConnected && stage.contains(trigger) ? trigger : node || stage);
  }

  return <>
    <Sheet open={detailOpen && Boolean(selectedNode)} dirty={editingDirty} busy={Boolean(busyAction)} onDiscard={() => setEditing(false)} onOpenChange={(open) => { setDetailOpen(open); if (!open) setEditing(false); }}>
      <SheetContent ref={popoverRef} showCloseButton={false}
        className="memory-detail-sheet h-[100dvh] w-full gap-0 [padding:var(--safe-top)_var(--safe-right)_var(--safe-bottom)_var(--safe-left)] sm:w-[min(42rem,90vw)] sm:max-w-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          popoverRef.current?.querySelector<HTMLButtonElement>('[aria-label="关闭记忆详情"]')?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreTrigger(); }}>
        <SheetHeader className="relative shrink-0 border-b border-[var(--t2-line)] p-5 pr-16 text-left">
          <SheetDescription className="text-xs">
            {selectedNode ? memoryKindLabel(selectedNode.kind) : "记忆"}
            {selectedNode && lifeResultLabel(selectedNode.record) ? ` · ${lifeResultLabel(selectedNode.record)}` : ""}
          </SheetDescription>
          <SheetTitle className="line-clamp-2 break-words text-base font-semibold leading-7 sm:text-lg">{selectedNode ? memoryDisplayTitle(selectedNode.record) : "记忆详情"}</SheetTitle>
          <SheetClose asChild>
            <T2Button type="button" variant="ghost" size="icon" aria-label="关闭记忆详情" className="absolute right-4 top-4 size-11"><X aria-hidden="true" /></T2Button>
          </SheetClose>
        </SheetHeader>

        {selectedNode ? <div key={selectedNode.id} className="soft-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 sm:p-6"
          tabIndex={0} aria-label="记忆正文与来源" aria-busy={Boolean(busyAction)}>
          {editing && !readOnly ? <div className="grid gap-4">
            {!shared && <T2Label className="grid gap-2 text-sm">记忆摘要
              <T2Input data-memory-summary-editor value={summaryDraft} maxLength={40} onChange={(event) => setSummaryDraft(event.target.value)} aria-label="记忆摘要" />
            </T2Label>}
            <T2Label className="grid gap-2 text-sm" htmlFor="memory-content-draft">记忆正文
              <Textarea id="memory-content-draft" value={contentDraft} onChange={(event) => setContentDraft(event.target.value)}
                rows={9} placeholder="把真正发生的事告诉 TA" />
            </T2Label>
            {!shared && <><T2Label className="grid gap-2 text-sm">自定义标签
              <T2Input value={tagsDraft} onChange={(event) => setTagsDraft(event.target.value)} aria-label="记忆标签" placeholder="用空格或逗号分隔标签" />
              <span className="text-xs text-muted-foreground">已有分类保持不变。</span>
            </T2Label>
            <div className="grid gap-2 text-sm">
              <div className="flex justify-between"><span>重要性</span><span>{importanceDraft}%</span></div>
              <Slider aria-label="记忆重要性" value={[importanceDraft]} min={0} max={100} step={1} onValueChange={([value]) => setImportanceDraft(value)} />
            </div></>}
          </div> : <>
            <p className="whitespace-pre-wrap break-words text-base leading-8 text-foreground">{selectedNode.record.content || "这条记忆没有正文。"}</p>
            {shared ? (
              <div className="mt-4 flex flex-wrap items-center gap-2 text-xs leading-6 text-muted-foreground">
                {factKindLabel ? (
                  <span className="rounded-[2px] border border-[var(--t2-line)] px-2 py-0.5 text-[var(--t2-ink-2)]">
                    {factKindLabel}
                  </span>
                ) : null}
                {isCorrected ? (
                  <span className="rounded-[2px] border border-[var(--t2-line)] bg-[var(--t2-surface-soft)] px-2 py-0.5 text-[var(--t2-ink)]">
                    已按你的更正更新
                  </span>
                ) : null}
                {localDay ? <span>角色日期 {localDay}</span> : null}
                {selectedNode.record.created_at ? (
                  <span>记录于 {formatDate(selectedNode.record.created_at, displayTimezone)}</span>
                ) : null}
              </div>
            ) : <><div className="mt-5 flex flex-wrap gap-2">
              {selectedNode.tags.length ? selectedNode.tags.map((tag) => <span key={tag}
                className="border border-[var(--t2-line)] px-2 py-1 text-xs text-[var(--t2-ink-2)]">{memoryTagLabel(tag)}</span>)
                : <span className="text-xs text-muted-foreground">暂无标签</span>}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs leading-6 text-muted-foreground">
              <span>重要性 {Math.round(selectedNode.importance * 100)}%</span>
              <span>更新 {formatDate(selectedNode.record.updated_at || selectedNode.record.created_at, displayTimezone)}</span>
            </div>
            <MemoryProvenancePanel scope={scope} />
            <div className="mt-3">
            <T2ContextPanel label="记忆使用方式">
              <AccessActions permission="memories.manage" disabled={readOnly} className="memory-use-settings">
                <section aria-label="事实标记">
                  <h4>事实标记</h4>
                  <T2Label><span>重要事实<small>保留你的重要性标记</small></span>
                    <T2Switch aria-label="重要事实" checked={selectedMetadata.user_marked_important === true} disabled={Boolean(busyAction)}
                      onCheckedChange={value => void setMemoryActionSelected("mark_important", value)} /></T2Label>
                  <T2Label><span>内容不正确<small>标注这条记忆存在错误</small></span>
                    <T2Switch aria-label="内容不正确" checked={selectedMetadata.user_marked_incorrect === true} disabled={Boolean(busyAction)}
                      onCheckedChange={value => void setMemoryActionSelected("mark_incorrect", value)} /></T2Label>
                </section>
                <section aria-label="引用权限">
                  <h4>引用权限</h4>
                  <T2Label><span>主动联系引用<small>允许 TA 主动联系时提及这条记忆</small></span>
                    <T2Switch aria-label="主动联系引用" checked={selectedMetadata.proactive_source_forbidden !== true} disabled={Boolean(busyAction)}
                      onCheckedChange={value => void setMemoryActionSelected("prohibit_proactive", !value)} /></T2Label>
                  <T2Label><span>使用这条记忆<small>关闭后保留原记录，可随时恢复</small></span>
                    <T2Switch aria-label="使用这条记忆" checked={selectedMetadata.continuity_hidden !== true} disabled={Boolean(busyAction)}
                      onCheckedChange={value => void setMemoryActionSelected("hide_from_continuity", !value)} /></T2Label>
                </section>
                <p>暂停使用会停用当前召回和关系脉络引用；已有聊天、日记和关系不会改写。</p>
              </AccessActions>
            </T2ContextPanel>
            </div></>}
          </>}
        </div> : null}

        {!readOnly && canOperateMemory && <SheetFooter className="m-0 shrink-0 border-t border-[var(--t2-ink)] bg-[var(--t2-paper)] p-4">
          {editing ? <div className="grid grid-cols-2 gap-2">
            <T2Button type="button" onClick={() => void updateSelected()} disabled={Boolean(busyAction) || !contentDraft.trim() || invalidSummary}>{busyAction === "update" ? "保存中" : "保存"}</T2Button>
            <T2Button type="button" variant="ghost" disabled={Boolean(busyAction)} onClick={() => void guardAction(editingDirty, () => setEditing(false))}>取消</T2Button>
          </div> : <div className="grid gap-2 sm:grid-cols-2">
            <T2Button type="button" data-memory-edit-trigger disabled={Boolean(busyAction)} onClick={() => setEditing(true)}><Pencil className="size-4" />纠正记忆</T2Button>
            <T2Button type="button" variant="ghost" disabled={Boolean(busyAction)} onClick={() => setForgetConfirmOpen(true)}><Trash2 className="size-4" />让 TA 忘记这件事</T2Button>
          </div>}
        </SheetFooter>}
      </SheetContent>
    </Sheet>
    <ThemedDialog open={!readOnly && forgetConfirmOpen && canOperateMemory} title="确认永久遗忘？" destructiveConfirm busy={Boolean(busyAction)}
      description={shared ? "确认后，TA 将停止使用这段记忆。引用了这段内容的日记会按剩余素材重新整理。" : "确认后，TA 会在当前角色的全部时间线中永久停止使用这段内容。聊天记录和已写好的日记仍可查阅。TA 将停止引用受影响的旧日记。"}
      confirmLabel={busyAction === "forget" ? "正在遗忘…" : "确认永久遗忘"} cancelLabel="保留记忆" icon={<Trash2 className="size-5" />}
      onClose={() => { if (busyAction !== "forget") setForgetConfirmOpen(false); }} onConfirm={() => void forgetSelected()} />
  </>;
}
