import { GripVertical, MoveUpRight, X } from "lucide-react";
import { T2Button } from "~/components/ui/t2-button";
import type { MemoryGraphCanvasViewScope } from "./MemoryGraphCanvas";
import { memoryDisplayTitle, memoryKindLabel } from "./memoryGraphCanvasShared";

/** 节点旁的非模态短预览；完整正文与操作仍由用户明确打开详情。 */
export function MemoryNodePreview({ scope }: { scope: MemoryGraphCanvasViewScope }) {
  const { selectedNode, previewAnchor, previewRef } = scope;
  if (!selectedNode || previewAnchor?.memoryId !== selectedNode.id) return null;
  const title = memoryDisplayTitle(selectedNode.record);
  const closePreview = () => {
    const node = scope.stageRef.current?.querySelector<SVGGElement>(`[data-node-id="${selectedNode.id}"]`);
    scope.selectMemoryNode(null);
    if (node) scope.focusWithoutPanning(node);
  };
  return <div ref={previewRef} data-memory-preview data-memory-preview-id={selectedNode.id}
    role="region" aria-labelledby="memory-preview-title" aria-hidden={scope.detailOpen || undefined} inert={scope.detailOpen || undefined}
    className={scope.detailOpen ? "memory-node-preview pointer-events-none opacity-0" : "memory-node-preview"}
    style={{ left: `${previewAnchor.x}%`, top: `${previewAnchor.y}%`, maxHeight: scope.previewMaxHeight }}
    onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); closePreview(); } }}>
    <div className="flex min-w-0 items-start border-b border-[var(--t2-line)]">
      <T2Button type="button" variant="ghost" data-popover-drag-handle
        aria-label={`移动记忆预览：${title}`} title="拖动标题或按方向键移动预览"
        className="h-auto min-h-11 min-w-0 flex-1 cursor-grab touch-none items-start justify-start gap-2 whitespace-normal px-3 py-3 text-left active:cursor-grabbing"
        onPointerDown={scope.startPreviewDrag} onPointerMove={scope.movePreview}
        onPointerUp={scope.endPreviewDrag} onPointerCancel={scope.endPreviewDrag}
        onLostPointerCapture={scope.endPreviewDrag} onKeyDown={scope.movePreviewWithKeyboard}>
        <GripVertical aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span id="memory-preview-title" className="line-clamp-3 min-w-0 break-words text-sm leading-6">{title}</span>
      </T2Button>
      <T2Button type="button" variant="ghost" size="icon" aria-label="关闭记忆预览" className="m-1 shrink-0" onClick={closePreview}>
        <X aria-hidden="true" className="size-4" />
      </T2Button>
    </div>
    <div className="soft-scrollbar min-h-0 overflow-y-auto px-4 py-3">
      <p className="text-xs text-muted-foreground">{memoryKindLabel(selectedNode.kind)}</p>
      <p className="mt-2 line-clamp-4 break-words text-sm leading-6 text-foreground">
        {selectedNode.record.content || "这条记忆没有正文。"}
      </p>
    </div>
    <div className="shrink-0 px-3 pb-3">
      <T2Button type="button" size="sm" className="w-full justify-between" data-preview-open-detail
        onClick={(event) => { scope.detailTriggerRef.current = event.currentTarget; scope.setDetailOpen(true); }}>
        查看详情<MoveUpRight aria-hidden="true" className="size-4" />
      </T2Button>
    </div>
  </div>;
}
