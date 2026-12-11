import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, MouseEvent } from "react";

import { Textarea } from "~/components/ui/textarea";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { ThemedDialog } from "~/components/ui/themed-dialog";

import WorkshopIcon from "../components/WorkshopIcon";
import type { MemoryCandidate } from "../types";
import { farTitleScale, formatCameraHud, isFarView, layoutReadingGrid, memoryCardNo, type Rect } from "./memoryCanvasGeometry";
import { useMemoryCamera } from "./useMemoryCamera";

type Props = {
  generationBusy?: boolean;
  generationError?: string;
  lastGeneratedId?: string;
  locateId?: string;
  locateTicket?: number;
  onGenerate?: () => void;
  onCancelGenerate?: () => void;
  candidates: MemoryCandidate[];
  selectedIds: Set<string>;
  onToggle: (candidate: MemoryCandidate) => void;
  onEdit: (id: string, value: Pick<MemoryCandidate, "display_title" | "content">) => void;
  onAdd: (value: Pick<MemoryCandidate, "display_title" | "content">) => void;
  onDelete: (id: string) => void;
};
type Editor = { mode: "add"; x: number; y: number } | { mode: "edit"; id: string };

/**
 * 初始记忆画布（G-V1–V6）：卡片放在以原点为中心的世界坐标里，按阅读行列紧凑布局不重叠；
 * 视野是一台镜头，用 transform 平移缩放，拖动空白或卡片移动视野，点击卡片选择。
 * 缩放低于 60% 进入远景，卡片只留编号、状态和反向放大的标题。
 */
export default function Step3MemoryWall({ candidates, selectedIds, onToggle, onEdit, onAdd, onDelete, generationBusy, generationError, lastGeneratedId, locateId, locateTicket, onGenerate, onCancelGenerate }: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const [listLayout, setListLayout] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia("(max-width: 639px), (pointer: coarse)");
    const update = () => setListLayout(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const { camera, dragging, suppressClickRef, toWorld, recenter, focusRect, viewportHandlers } = useMemoryCamera(viewportRef, !listLayout);
  const [rects, setRects] = useState<Record<string, Rect>>({});
  const [editor, setEditor] = useState<Editor | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 800, height: 520 });
  const [readingId, setReadingId] = useState<string | null>(null);
  const reading = candidates.find(candidate => candidate.id === readingId);
  const generated = candidates.find(candidate => candidate.id === lastGeneratedId);
  const [browsedIndex, setBrowsedIndex] = useState(0);
  const [mobileView, setMobileView] = useState<"deck" | "list">("deck");
  const [mobileFilter, setMobileFilter] = useState<"all" | "selected">("all");
  const far = !listLayout && isFarView(camera);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(() => setViewportSize({ width: viewport.clientWidth, height: viewport.clientHeight }));
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);
  function locate(id: string, keyboard = false) {
    const card = worldRef.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"]`);
    if (listLayout) {
      setMobileFilter("all");
      card?.scrollIntoView({ inline: "center", block: "nearest" });
    } else if (rects[id]) focusRect(rects[id]);
    setBrowsedIndex(Math.max(0, candidates.findIndex(item => item.id === id)));
    if (keyboard) card?.querySelector<HTMLElement>(".workshop-memory-card-select")?.focus({ preventScroll: true });
  }
  const locateRequestedCard = useEffectEvent(() => { if (locateId) locate(locateId); });
  useEffect(() => { locateRequestedCard(); }, [locateTicket]);
  function browse(delta: number) {
    const index = Math.min(candidates.length - 1, Math.max(0, browsedIndex + delta));
    if (candidates[index]) locate(candidates[index].id, true);
  }

  // 内容、编辑态或删除确认变化时重新量尺寸并布局；量的是近景尺寸，远景只让卡片变矮、不重新布局（G-V6）。
  const layoutKey = candidates.map((c) => `${c.id}:${c.display_title}:${c.content}:${c.tags?.join(",")}`).join("|")
    + `#${editor?.mode === "edit" ? editor.id : ""}#${deletingId ?? ""}#${viewportSize.width}:${viewportSize.height}#${generationBusy}`;
  const measureCardLayout = useEffectEvent(() => {
    const world = worldRef.current;
    if (!world || listLayout) return;
    const wasFar = world.classList.contains("is-far");
    world.classList.remove("is-far");
    const cards = candidates.map((candidate) => world.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(candidate.id)}"]`));
    const generated = world.querySelector<HTMLElement>("[data-generate-card]");
    const placed = layoutReadingGrid([...cards, generated].map(card => ({ w: card?.offsetWidth ?? 260, h: card?.offsetHeight ?? 220 })), viewportSize.width, viewportSize.height);
    if (wasFar) world.classList.add("is-far");
    setRects(Object.fromEntries([...candidates.map((candidate, index) => [candidate.id, placed[index]]), ["generate", placed[candidates.length]]]));
  });
  useLayoutEffect(() => { measureCardLayout(); }, [layoutKey, listLayout]);

  function openAdd(x: number, y: number) {
    setEditor({ mode: "add", x, y });
    setTitle("");
    setContent("");
    setError("");
    setDeletingId(null);
  }
  function openAddAtCentre() {
    if (listLayout) { openAdd(0, 0); return; }
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    const point = toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
    openAdd(point.x - Math.min(260, viewportSize.width - 32) / 2, point.y - 120);
  }
  function openEdit(candidate: MemoryCandidate) {
    setEditor({ mode: "edit", id: candidate.id });
    setTitle(candidate.display_title);
    setContent(candidate.content);
    setError("");
    setDeletingId(null);
  }
  function save() {
    if (!content.trim()) { setError("记忆内容不能为空"); return; }
    const value = { display_title: title.trim() || "未命名记忆", content: content.trim() };
    if (editor?.mode === "add") onAdd(value);
    if (editor?.mode === "edit") onEdit(editor.id, value);
    setEditor(null);
  }
  /** 空白处右键：在世界坐标的落点新增一张卡片。 */
  function addAtContext(event: MouseEvent<HTMLDivElement>) {
    if (listLayout || (event.target as HTMLElement).closest(".workshop-memory-card")) return;
    event.preventDefault();
    const point = toWorld(event.clientX, event.clientY);
    openAdd(point.x, point.y);
  }
  function editorFields() {
    return <div className="workshop-memory-editor" onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === "Escape") setEditor(null);
    }}>
      <T2Input autoFocus aria-label="记忆标题" placeholder="记忆标题" value={title} onChange={(event) => setTitle(event.target.value)} />
      <Textarea aria-label="记忆内容" placeholder="写下角色开局就记得的事" value={content} onChange={(event) => { setContent(event.target.value); setError(""); }} />
      {error && <p role="alert" className="workshop-memory-editor-error">{error}</p>}
      <div className="workshop-memory-editor-actions">
        <T2Button type="button" variant="ghost" onClick={() => setEditor(null)}>取消</T2Button>
        <T2Button type="button" onClick={save}>保存</T2Button>
      </div>
    </div>;
  }

  const worldStyle = {
    transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.s})`,
    "--inv": farTitleScale(camera).toFixed(3),
  } as CSSProperties;
  const gridStyle: CSSProperties = {
    backgroundPosition: `calc(50% + ${camera.x}px) calc(50% + ${camera.y}px)`,
    backgroundSize: `${24 * camera.s}px ${24 * camera.s}px`,
  };

  const visibleCandidates = listLayout && mobileFilter === "selected"
    ? candidates.filter((candidate) => selectedIds.has(candidate.id))
    : candidates;

  return <div className="workshop-memory-canvas" data-layout={listLayout ? "list" : "canvas"} data-mobile-view={listLayout ? mobileView : undefined}>
    <div className="workshop-memory-canvas-toolbar">
      <div className="workshop-memory-canvas-overview">
        <span role="status" className={listLayout ? "sr-only" : "workshop-memory-canvas-counts"}><span>已选 {selectedIds.size}</span><span>· 候选 {candidates.length}</span></span>
        {!listLayout ? <>
          <span className="workshop-memory-canvas-coord" aria-hidden="true">{formatCameraHud(camera)}</span>
          <div className="workshop-memory-canvas-navigation">
            <T2Button type="button" variant="ghost" size="sm" className="workshop-memory-browse" aria-label="上一张" disabled={candidates.length < 2 || browsedIndex === 0} onClick={() => browse(-1)}><WorkshopIcon name="chevron-right" className="rotate-180" size={16} /></T2Button>
            <T2Button type="button" variant="ghost" size="sm" className="workshop-memory-browse" aria-label="下一张" disabled={candidates.length < 2 || browsedIndex >= candidates.length - 1} onClick={() => browse(1)}><WorkshopIcon name="chevron-right" size={16} /></T2Button>
            <T2Button type="button" variant="outline" size="sm" onClick={() => { recenter(); setBrowsedIndex(0); }} aria-label="回到中心">居中</T2Button>
          </div>
        </> : (
          <div className="flex w-full items-center justify-between gap-2">
            <div className="workshop-memory-mobile-segment" role="group" aria-label="筛选记忆">
              <T2Button type="button" variant="ghost" size="sm" aria-pressed={mobileFilter === "all"} onClick={() => setMobileFilter("all")}>全部 {candidates.length}</T2Button>
              <T2Button type="button" variant="ghost" size="sm" aria-pressed={mobileFilter === "selected"} onClick={() => setMobileFilter("selected")}>已选 {selectedIds.size}</T2Button>
            </div>
            <div className="workshop-memory-mobile-segment" role="group" aria-label="视图切换">
              <T2Button type="button" variant="ghost" size="sm" aria-pressed={mobileView === "deck"} onClick={() => setMobileView("deck")}>卡片</T2Button>
              <T2Button type="button" variant="ghost" size="sm" aria-pressed={mobileView === "list"} onClick={() => setMobileView("list")}>列表</T2Button>
            </div>
          </div>
        )}
      </div>
      <div className="workshop-memory-canvas-actions">
        {!listLayout && onGenerate && <T2Button type="button" variant="ghost" size="sm" onClick={() => {
          if (rects.generate) focusRect(rects.generate);
          worldRef.current?.querySelector<HTMLElement>("[data-generate-card] button:not(:disabled)")?.focus({ preventScroll: true });
        }}>去生成卡</T2Button>}
        {listLayout && onGenerate && (
          generationBusy
            ? <T2Button type="button" variant="outline" size="sm" onClick={onCancelGenerate}>停止等待</T2Button>
            : <T2Button type="button" variant="outline" size="sm" onClick={onGenerate}><WorkshopIcon name="sparkles" size={14} />{generationError ? "重试生成" : "生成一条"}</T2Button>
        )}
        <T2Button type="button" variant="ghost" size="sm" onClick={openAddAtCentre}>
          手工新增
        </T2Button>
        {generated && <T2Button type="button" variant="link" size="sm" onClick={() => locate(generated.id, true)}>查看新增</T2Button>}
      </div>
    </div>
    {!generationError && generated && <span className="sr-only" role="status">{selectedIds.has(generated.id) ? "新记忆已加入选择。" : "已追加一条新记忆，尚未选择。"}</span>}
    <div ref={viewportRef} className="workshop-memory-canvas-viewport" tabIndex={listLayout ? undefined : 0} data-dragging={dragging}
      aria-label={listLayout ? "初始记忆选牌" : "初始记忆画布，方向键移动视野，C 回到中心，加减号缩放"} style={listLayout ? undefined : { ...gridStyle, "--memory-card-width": `${Math.min(260, viewportSize.width - 32)}px` } as CSSProperties}
      onContextMenu={addAtContext} {...(listLayout ? {} : viewportHandlers)}
      onClickCapture={(event) => { if (!listLayout && suppressClickRef.current) { event.preventDefault(); event.stopPropagation(); } }}>
      {visibleCandidates.length === 0 && !editor && (
        <div className="workshop-memory-wall-empty">
          <p>{mobileFilter === "selected" && candidates.length > 0 ? "还没有选中的记忆" : "暂无初始记忆"}</p>
          {mobileFilter === "selected" && candidates.length > 0 && (
            <T2Button type="button" variant="link" size="sm" onClick={() => setMobileFilter("all")}>查看全部候选</T2Button>
          )}
        </div>
      )}
      <div ref={worldRef} className={far ? "workshop-memory-canvas-world is-far" : "workshop-memory-canvas-world"} style={listLayout ? undefined : worldStyle}>
        <span className="workshop-memory-origin" aria-hidden="true" />
        {visibleCandidates.map((candidate, index) => {
          const selected = selectedIds.has(candidate.id);
          const editing = editor?.mode === "edit" && editor.id === candidate.id;
          const rect = rects[candidate.id];
          return <article key={candidate.id} data-card-id={candidate.id} className="workshop-memory-card" data-kind={candidate.kind} data-selected={selected} data-editing={editing || undefined} data-new={candidate.id === lastGeneratedId}
            onFocusCapture={() => {
              if (!rect || listLayout) return;
              const view = viewportRef.current?.getBoundingClientRect();
              const card = worldRef.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(candidate.id)}"]`)?.getBoundingClientRect();
              if (view && card && (card.left < view.left || card.right > view.right || card.top < view.top || card.bottom > view.bottom)) locate(candidate.id);
            }}
            style={listLayout ? undefined : rect ? { left: rect.x, top: rect.y } : { visibility: "hidden" }}>
            {editing ? editorFields() : <>
              <div className="workshop-memory-card-top">
                <span className="workshop-memory-card-no">{memoryCardNo(index)}</span>
                <span className="workshop-memory-card-marker" data-selected={selected}>{selected ? "✓ 已选" : candidate.id === lastGeneratedId ? "新生成" : "待选"}</span>
                <div className="workshop-memory-card-actions">
                  <T2Button type="button" variant="ghost" size="icon" aria-label={`编辑 ${candidate.display_title}`} title="编辑记忆" onClick={() => openEdit(candidate)}><WorkshopIcon name="pencil-line" size={16} /></T2Button>
                  <T2Button type="button" variant="ghost" size="icon" aria-label={`删除 ${candidate.display_title}`} title="删除记忆" onClick={() => { setDeletingId(candidate.id); setEditor(null); }}><WorkshopIcon name="trash-2" size={16} /></T2Button>
                </div>
              </div>
              {deletingId === candidate.id ? <div className="workshop-memory-delete-confirm">
                <p>删除这条记忆？</p>
                <T2Button type="button" variant="ghost" onClick={() => setDeletingId(null)}>取消</T2Button>
                <T2Button type="button" variant="destructive" onClick={() => { onDelete(candidate.id); setDeletingId(null); }}>删除</T2Button>
              </div> : <T2Button type="button" variant="ghost" className="workshop-memory-card-select" aria-pressed={selected}
                aria-label={`${selected ? "取消选择" : "选择"} ${candidate.display_title}`} onClick={() => onToggle(candidate)}>
                <span className="workshop-memory-card-title">{candidate.display_title}</span>
                <span className="workshop-memory-card-body">{candidate.content}</span>
                {candidate.tags?.length > 0 && <span className="workshop-memory-card-tags" aria-label="记忆标签">
                  {candidate.tags.map((tag, tagIndex) => <span key={`${candidate.id}-${tagIndex}-${tag}`} className="workshop-memory-card-tag">{tag}</span>)}
                </span>}
              </T2Button>}
              {!deletingId && <T2Button type="button" variant="link" size="sm" className="workshop-memory-expand"
                onClick={() => setReadingId(candidate.id)}>阅读完整记忆</T2Button>}
            </>}
          </article>;
        })}
        {onGenerate && <article className="workshop-memory-card workshop-memory-generate-card" data-generate-card onFocusCapture={(event) => {
          if (listLayout) return;
          const view = viewportRef.current?.getBoundingClientRect();
          const card = event.currentTarget.getBoundingClientRect();
          if (view && rects.generate && (card.left < view.left || card.right > view.right || card.top < view.top || card.bottom > view.bottom)) focusRect(rects.generate);
        }}
          style={listLayout ? undefined : rects.generate ? { left: rects.generate.x, top: rects.generate.y } : { visibility: "hidden" }} aria-busy={generationBusy}>
          <WorkshopIcon name="sparkles" size={22} />
          <T2Button type="button" variant="outline" disabled={generationBusy} onClick={onGenerate}>
            {generationBusy ? "正在生成一条…" : generationError ? "重试生成一条记忆" : "生成一条记忆"}
          </T2Button>
          {generationBusy && <T2Button type="button" variant="ghost" onClick={onCancelGenerate}>停止等待</T2Button>}
        </article>}
        {editor?.mode === "add" && <article className="workshop-memory-card workshop-memory-new-card" style={listLayout ? undefined : { left: editor.x, top: editor.y }}>
          <p className="workshop-memory-card-title">新增初始记忆</p>{editorFields()}
        </article>}
      </div>
    </div>
    <ThemedDialog open={Boolean(reading)} title={reading?.display_title ?? "完整记忆"} confirmLabel="关闭" cancelLabel={null}
      onConfirm={() => setReadingId(null)} onClose={() => setReadingId(null)}>
      <p className="workshop-memory-full-content">{reading?.content}</p>
    </ThemedDialog>
  </div>;
}
