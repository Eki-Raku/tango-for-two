import { Copy, Reply } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "~/components/ui/sheet";
import { T2Button } from "~/components/ui/t2-button";
import { useT2Notice } from "~/hooks/useT2Notice";
import { T2Toast } from "~/components/ui/t2-toast";

/** 长按不抢滚动手势；桌面悬停和键盘聚焦均可发现操作。 */
export function ChatMessageInteraction({ children, text, enabled, onReply, tabIndex }: {
  children: ReactNode; text: string; enabled: boolean; onReply?: () => void; tabIndex: number;
}) {
  const [open, setOpen] = useState(false);
  const replying = useRef(false);
  const longPressed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const origin = useRef({ x: 0, y: 0 });
  const host = useRef<HTMLDivElement>(null);
  const { notice, showError, showNotice, clearNotice } = useT2Notice();
  const cancel = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => cancel, []);
  const reply = () => { if (open) { replying.current = true; setOpen(false); } else onReply?.(); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setOpen(false); showNotice("已复制"); }
    catch { showError("复制失败，请重试"); }
  };
  return <div ref={host} className="chat-message-interaction"
    onClickCapture={event => { if (longPressed.current && host.current?.contains(event.target as Node)) { longPressed.current = false; event.preventDefault(); event.stopPropagation(); } }}
    onContextMenu={event => { if (enabled && !open && host.current?.contains(event.target as Node)) { event.preventDefault(); setOpen(true); } }}
    onKeyDown={event => { if (enabled && !open && event.key === "F10" && event.shiftKey) { event.preventDefault(); setOpen(true); } }}
    onPointerDown={event => { if (!enabled || open || !host.current?.contains(event.target as Node)) return; longPressed.current = false; if (event.pointerType === "mouse" || event.button !== 0) return; cancel(); origin.current = { x: event.clientX, y: event.clientY }; timer.current = setTimeout(() => { longPressed.current = true; setOpen(true); }, 450); }}
    onPointerMove={event => { if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 8) cancel(); }}
    onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel}>
    {children}
    {enabled && <div className="chat-message-tools" aria-label="消息操作">
      {onReply && <T2Button variant="ghost" size="icon" className="size-11" data-chat-row-action tabIndex={tabIndex} aria-label="引用消息" onClick={reply}><Reply className="size-4" /></T2Button>}
      {text && <T2Button variant="ghost" size="icon" className="size-11" data-chat-row-action tabIndex={tabIndex} aria-label="复制消息" onClick={() => void copy()}><Copy className="size-4" /></T2Button>}
    </div>}
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" className="chat-context-panel" onCloseAutoFocus={event => { event.preventDefault(); if (replying.current) { replying.current = false; onReply?.(); } else host.current?.closest<HTMLElement>("[data-message-id]")?.focus(); }}>
        <SheetHeader><SheetTitle>消息操作</SheetTitle><SheetDescription className="sr-only">{onReply ? "引用或复制这条消息。" : "复制这条消息。"}</SheetDescription></SheetHeader>
        <div className="chat-context-body flex gap-3">
          {onReply && <T2Button className="min-h-11 flex-1" onClick={reply}><Reply className="size-4" />引用回复</T2Button>}
          {text && <T2Button variant="outline" className="min-h-11 flex-1" onClick={() => void copy()}><Copy className="size-4" />复制</T2Button>}
        </div>
      </SheetContent>
    </Sheet>
    <T2Toast message={notice?.message || ""} tone={notice?.tone} onDismiss={clearNotice} />
  </div>;
}
