import { useRef } from "react";

import { Skeleton } from "~/components/ui/skeleton";
import { useSkeletonMotion } from "~/features/motion/useSkeletonMotion";
import { cn } from "~/lib/utils";

/** 单行文字占位。 */
function SkeletonLine({ className }: { className?: string }) {
  return <Skeleton tone="line" motion="line" className={cn("h-3", className)} />;
}

/** 聊天记录骨架：一条时间分隔线加三条左右交错的气泡。 */
export function ChatTranscriptSkeleton() {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  useSkeletonMotion(scopeRef, "breathe");

  const rows = [
    { side: "left", width: "w-[72%]" },
    { side: "right", width: "w-[56%]" },
    { side: "left", width: "w-[64%]" },
  ];

  return (
    <div ref={scopeRef} data-skeleton-kind="chat-transcript" className="grid gap-4" aria-hidden="true">
      <div className="flex items-center gap-3 pb-1">
        <Skeleton tone="line" motion="line" className="h-px flex-1" />
        <Skeleton tone="muted" motion="line" className="h-3 w-16 sm:w-24" />
        <Skeleton tone="line" motion="line" className="h-px flex-1" />
      </div>
      {rows.map((row, index) => (
        <div key={index} className={cn("flex", row.side === "right" ? "justify-end" : "justify-start")}>
          <div
            data-skeleton-motion="block"
            className={cn(
              "grid gap-2 rounded-[var(--surface-radius-bubble)] p-4",
              row.width,
              row.side === "right" ? "bg-primary/8" : "bg-background/36",
            )}
          >
            <SkeletonLine className="w-full" />
            <SkeletonLine className={index === 1 ? "w-3/5" : "w-4/5"} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 日记页骨架：左侧日历、右侧正文，与 Diary.tsx 的两栏顶线分区对齐。 */
export function DiaryPageSkeleton() {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  useSkeletonMotion(scopeRef, "breathe");

  return (
    <div
      ref={scopeRef}
      data-skeleton-kind="diary-page"
      className="grid gap-5 xl:h-full xl:min-h-0 xl:grid-cols-[minmax(18rem,0.32fr)_minmax(0,0.68fr)]"
      aria-hidden="true"
    >
      <aside className="t2-diary-calendar p-5">
        <div className="mb-5 flex items-center justify-between">
          <Skeleton tone="muted" motion="line" className="h-7 w-28" />
          <Skeleton tone="muted" motion="block" className="size-8" />
        </div>
        <div className="grid grid-cols-7 gap-2">
          {Array.from({ length: 35 }).map((_, index) => (
            <Skeleton
              key={index}
              tone={index % 9 === 0 ? "accent" : "line"}
              motion="block"
              className="aspect-square"
            />
          ))}
        </div>
        <SkeletonLine className="mt-5 w-4/5" />
      </aside>
      <article className="t2-diary-reader min-h-[20rem] p-6 md:min-h-[31rem] md:p-8">
        <Skeleton tone="muted" motion="line" className="mb-4 h-5 w-36" />
        <Skeleton tone="accent" motion="block" className="mb-8 h-12 w-52" />
        <div className="grid gap-4">
          <SkeletonLine />
          <SkeletonLine className="w-11/12" />
          <SkeletonLine className="w-4/5" />
          <SkeletonLine className="w-2/3" />
        </div>
      </article>
    </div>
  );
}

/**
 * 记忆星图精密骨架节点（D1/D6 Precision-Print Star Atlas）：
 * 以中心天体观测环 (320, 200) 为坐标原点，分别映射实心长期记忆星点与空心短期记忆星点。
 */
const memoryNodes = [
  { id: "polaris", cx: 320, cy: 196, r: 7, ringRadius: 18, kind: "long", code: "MEM-01" },
  { id: "vega", cx: 214, cy: 134, r: 5.5, ringRadius: 13, kind: "long", code: "MEM-02" },
  { id: "altair", cx: 432, cy: 142, r: 5, ringRadius: 12, kind: "short", code: "MEM-03" },
  { id: "deneb", cx: 164, cy: 246, r: 4.5, ringRadius: 0, kind: "short", code: "MEM-04" },
  { id: "antares", cx: 266, cy: 298, r: 6, ringRadius: 14, kind: "long", code: "MEM-05" },
  { id: "spica", cx: 416, cy: 278, r: 4.5, ringRadius: 0, kind: "short", code: "MEM-06" },
  { id: "rigel", cx: 504, cy: 214, r: 4, ringRadius: 11, kind: "short", code: "MEM-07" },
] as const;

const memoryLinks = [
  ["polaris", "vega"],
  ["polaris", "altair"],
  ["polaris", "antares"],
  ["polaris", "spica"],
  ["vega", "deneb"],
  ["deneb", "antares"],
  ["altair", "rigel"],
  ["spica", "rigel"],
] as const;

/** 按 id 取骨架节点，找不到时退回第一个。 */
function getMemoryNode(id: (typeof memoryNodes)[number]["id"]) {
  return memoryNodes.find((node) => node.id === id) ?? memoryNodes[0];
}

/** 记忆图谱骨架：D1/D6 精密星图测绘仪与星座丝线骨架。 */
export function MemoryGraphSkeleton() {
  const scopeRef = useRef<HTMLElement | null>(null);
  useSkeletonMotion(scopeRef, "graph");

  return (
    <section
      ref={scopeRef}
      data-skeleton-kind="memory-graph"
      className="memory-graph-stage relative min-h-[320px] flex-1 overflow-hidden border border-[var(--t2-line)] md:min-h-[520px]"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">正在加载记忆</span>

      {/* 左上与右上加载状态占位 */}
      <div className="pointer-events-none absolute top-4 right-4 left-4 z-10 flex items-center justify-between gap-4">
        <div className="inline-flex items-center gap-2 rounded-[var(--t2-radius-control,4px)] border border-[var(--t2-line)] bg-[var(--t2-panel)] px-3 py-1.5">
          <span className="size-1.5 rounded-full bg-[var(--t2-accent)]" />
          <span className="text-[11px] tracking-[0.04em] text-[var(--t2-ink-3)]">
            正在加载记忆
          </span>
        </div>
        <div className="hidden items-center gap-2 rounded-[var(--t2-radius-control,4px)] border border-[var(--t2-line)] bg-[var(--t2-panel)] px-3 py-1.5 sm:inline-flex">
          <Skeleton tone="muted" motion="line" className="h-2.5 w-24" />
        </div>
      </div>

      <svg
        className="absolute inset-0 h-full w-full"
        viewBox="0 0 640 420"
        role="presentation"
        focusable="false"
      >
        {/* 天体坐标同心环与十字准星线 */}
        <g stroke="var(--t2-line)" strokeWidth="1" fill="none" opacity="0.72">
          <line x1="320" y1="28" x2="320" y2="368" strokeDasharray="2 6" vectorEffect="non-scaling-stroke" />
          <line x1="72" y1="196" x2="568" y2="196" strokeDasharray="2 6" vectorEffect="non-scaling-stroke" />
          <circle cx="320" cy="196" r="76" vectorEffect="non-scaling-stroke" />
          <circle cx="320" cy="196" r="142" strokeDasharray="3 5" vectorEffect="non-scaling-stroke" />
          <circle cx="320" cy="196" r="204" strokeOpacity="0.55" vectorEffect="non-scaling-stroke" />
        </g>

        {/* 1px 星座引力连线 */}
        <g>
          {memoryLinks.map(([from, to]) => {
            const source = getMemoryNode(from);
            const target = getMemoryNode(to);

            return (
              <line
                key={`${from}-${to}`}
                data-skeleton-motion="link"
                x1={source.cx}
                y1={source.cy}
                x2={target.cx}
                y2={target.cy}
                vectorEffect="non-scaling-stroke"
                stroke="var(--t2-line-strong)"
                strokeWidth="1.15"
                strokeLinecap="round"
              />
            );
          })}
        </g>

        {/* 星点外环与实心/空心双态记忆节点 */}
        <g>
          {memoryNodes.map((node) => (
            <g key={node.id}>
              {node.ringRadius > 0 ? (
                <circle
                  cx={node.cx}
                  cy={node.cy}
                  r={node.ringRadius}
                  fill="none"
                  stroke={node.id === "polaris" ? "var(--t2-border-accent)" : "var(--t2-line-strong)"}
                  strokeWidth="1"
                  strokeDasharray={node.id === "polaris" ? undefined : "2 3"}
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              <circle
                data-skeleton-motion="node"
                cx={node.cx}
                cy={node.cy}
                r={node.r}
                fill={
                  node.id === "polaris"
                    ? "var(--t2-accent)"
                    : node.kind === "long"
                      ? "var(--t2-ink)"
                      : "var(--t2-panel)"
                }
                stroke={
                  node.id === "polaris"
                    ? "var(--t2-accent)"
                    : node.kind === "long"
                      ? "var(--t2-ink)"
                      : "var(--t2-ink-2)"
                }
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
        </g>
      </svg>
    </section>
  );
}

/** 角色卡骨架：四张与真实卡片同尺寸的占位，圆角由 .role-mobile-card 承载。 */
export function RoleGridSkeleton() {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  useSkeletonMotion(scopeRef, "breathe");

  return (
    <div
      ref={scopeRef}
      data-skeleton-kind="role-grid"
      className="contents"
      aria-hidden="true"
    >
      {Array.from({ length: 4 }).map((_, index) => (
        <article
          key={index}
          data-skeleton-motion="block"
          className="role-mobile-card relative grid h-[340px] w-[240px] shrink-0 snap-center content-end gap-3 overflow-hidden rounded-[var(--t2-radius-card,4px)] border border-[var(--t2-line)] bg-[var(--t2-panel)] p-5"
        >
          <div className="pointer-events-none absolute inset-2.5 rounded-[2px] border border-[var(--t2-line)] bg-[var(--t2-surface-soft)]" />
          <Skeleton tone="muted" motion="line" className="relative h-3 w-20" />
          <Skeleton tone="line" motion="line" className="relative h-6 w-28" />
          <Skeleton tone="line" motion="line" className="relative h-2.5 w-32" />
        </article>
      ))}
    </div>
  );
}

/** 角色编辑骨架：切角头像、四个字段和一块长文本，与编辑页的顶线分区对齐。 */
export function RoleEditSkeleton() {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  useSkeletonMotion(scopeRef, "lines");

  return (
    <div ref={scopeRef} data-skeleton-kind="role-edit" className="grid gap-6" aria-hidden="true">
      <section className="t2-section">
        <div className="flex flex-wrap items-center gap-5">
          <Skeleton tone="accent" motion="block" className="t2-avatar-cut size-20 shrink-0 sm:size-24" />
          <div className="grid min-w-0 flex-1 gap-3">
            <Skeleton tone="muted" motion="line" className="h-7 w-40 max-w-full" />
            <SkeletonLine className="w-3/5" />
          </div>
        </div>
        <div className="mt-8 grid gap-5 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="grid gap-2">
              <SkeletonLine className="w-24 max-w-full" />
              <Skeleton tone="surface" motion="line" className="h-11 rounded-[var(--surface-radius-field)]" />
            </div>
          ))}
        </div>
        <div className="mt-6 grid gap-2">
          <SkeletonLine className="w-24 max-w-full" />
          <Skeleton tone="surface" motion="block" className="h-28 rounded-[var(--surface-radius-field)]" />
        </div>
      </section>
    </div>
  );
}
