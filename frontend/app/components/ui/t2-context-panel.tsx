import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { T2Button } from "./t2-button";
import { ThemedDialog } from "./themed-dialog";

/** 按需阅读说明或记录，保持当前配置位置与关闭后的焦点。 */
export function T2ContextPanel({ label, title = label, children }: { label: string; title?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <T2Button variant="ghost" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>{label}<ArrowUpRight className="size-4" aria-hidden="true" /></T2Button>
    <ThemedDialog open={open} title={title} confirmLabel="知道了" cancelLabel={null} onClose={() => setOpen(false)} onConfirm={() => setOpen(false)}>
      <div className="space-y-5 text-sm leading-7">{children}</div>
    </ThemedDialog>
  </>;
}
