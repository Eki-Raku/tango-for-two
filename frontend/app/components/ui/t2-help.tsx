import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { CircleHelp } from "lucide-react";
import { Popover } from "radix-ui";

import { cn } from "~/lib/utils";
import { T2Button } from "./t2-button";

export type T2HelpProps = {
  label: string;
  /** 仅说明内容；需要链接、表单或操作时使用 Dialog/Popover。 */
  children: ReactNode;
  /** 悬停打开延迟（毫秒）；键盘聚焦与点击始终立即响应。 */
  openDelay?: number;
  /** 留出从触发键移到说明的时间（毫秒）。 */
  closeDelay?: number;
  /** 以整组关联控件避让，防止向上翻转的说明遮住同组标签或开关。 */
  anchorRef?: RefObject<HTMLElement | null>;
  className?: string;
};

export function T2HelpIcon() {
  return <CircleHelp aria-hidden="true" />;
}

/** T² 帮助：即时聚焦、非触屏悬停、点击固定；Escape/外点关闭，浮层自动避让视口。 */
export function T2Help({ label, children, openDelay = 200, closeDelay = 120, anchorRef, className }: T2HelpProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const focused = useRef(false);
  const touch = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchor = useMemo(() => open && anchorRef ? { current: {
    getBoundingClientRect: () => (anchorRef.current ?? trigger.current)?.getBoundingClientRect() ?? new DOMRect(),
    contextElement: anchorRef.current ?? undefined,
  } } : undefined, [anchorRef, open]);

  const cancelTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  const dismiss = useCallback(() => {
    cancelTimer();
    pinned.current = false;
    setOpen(false);
  }, [cancelTimer]);
  useEffect(() => {
    if (!open || !trigger.current) return;
    // root=null 的交集包含真实 overflow 祖先；防止 Portal 留在已滚走的入口旁。
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) dismiss();
    });
    observer.observe(trigger.current);
    return () => observer.disconnect();
  }, [open, dismiss]);
  const enter = () => {
    cancelTimer();
    if (openDelay <= 0) setOpen(true);
    else timer.current = setTimeout(() => setOpen(true), openDelay);
  };
  const leave = () => {
    cancelTimer();
    if (pinned.current || focused.current) return;
    timer.current = setTimeout(() => setOpen(false), Math.max(0, closeDelay));
  };

  return <span className={cn("t2-help", className)}>
    <Popover.Root open={open} onOpenChange={next => { if (!next) dismiss(); }}>
      {anchor && <Popover.Anchor virtualRef={anchor} />}
      <Popover.Trigger asChild aria-haspopup={undefined} aria-controls={open ? id : undefined}>
        <T2Button ref={trigger} type="button" variant="ghost" size="icon" className="t2-help-trigger size-[var(--t2-help-target)]"
          aria-label={label} aria-describedby={open ? id : undefined}
          onPointerDown={event => {
            touch.current = event.pointerType === "touch";
            cancelTimer();
          }}
          onPointerEnter={event => { if (event.pointerType !== "touch") enter(); }}
          onPointerLeave={event => { if (event.pointerType !== "touch") leave(); }}
          onFocus={() => {
            focused.current = true;
            if (!touch.current) { cancelTimer(); setOpen(true); }
          }}
          onBlur={() => { focused.current = false; touch.current = false; leave(); }}
          onClick={event => {
            // 阻止普通 toggle：第一次点击把已有 hover/focus 说明固定。
            event.preventDefault();
            cancelTimer();
            if (pinned.current) dismiss();
            else { pinned.current = true; setOpen(true); }
          }}
          onKeyDown={event => {
            touch.current = false;
            if (event.key === "Escape") { event.preventDefault(); dismiss(); }
          }}>
          <T2HelpIcon />
        </T2Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content id={id} role="tooltip" className="t2-help-content"
          side="bottom" align="end" sideOffset={6} collisionPadding={12}
          avoidCollisions hideWhenDetached sticky="always"
          onOpenAutoFocus={event => event.preventDefault()}
          onCloseAutoFocus={event => event.preventDefault()}
          onPointerEnter={event => { if (event.pointerType !== "touch") cancelTimer(); }}
          onPointerLeave={event => { if (event.pointerType !== "touch") leave(); }}
          onEscapeKeyDown={dismiss}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </span>;
}
