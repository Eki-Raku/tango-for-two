import { useEffect, type ReactNode } from "react";
import { validatePageHeaderProps } from "./pageHeaderModel";
import { formatStatValue, normalizeStatItems } from "../shell/statRowModel";

/** 页面名称供辅助技术识别；仅将实际操作与统计呈现为内容工具栏。 */
export function PageHeader({ title, action, avatar, stats, className = "" }: {
  title: string; action?: ReactNode; avatar?: ReactNode;
  stats?: { value: string | number; label: string }[]; className?: string;
}) {
  useEffect(() => {
    if (import.meta.env.DEV) {
      const result = validatePageHeaderProps({ title });
      if (result.ok === false) console.warn(result.reason);
    }
  }, [title]);
  return <>
    <h1 className="sr-only">{title}</h1>
    {action || avatar || stats?.length ? <div aria-label={`${title}操作`} className={`page-toolbar flex flex-wrap items-center gap-x-4 gap-y-2 ${className}`}>
    <div className="flex min-w-0 items-center gap-3">
      {avatar}
      {stats?.length ? <span className="flex flex-wrap gap-3 text-xs text-muted-foreground">{normalizeStatItems(stats).map(item => <span key={item.label}>{item.label} {formatStatValue(item.value)}</span>)}</span> : null}
    </div>
    {action && <div className="flex min-w-0 flex-wrap items-center gap-2">{action}</div>}
    </div> : null}
  </>;
}
