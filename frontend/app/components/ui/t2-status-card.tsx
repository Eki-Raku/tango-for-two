import type { ReactNode } from "react";

/** 纯展示状态卡；启用偏好、可执行条件及文案均由领域组件提供。 */
export function T2StatusCard({ children, detail }: { children: ReactNode; detail?: ReactNode }) {
  return <div className="rounded-[4px] border border-border/50 bg-background/35 p-3">
    <p role="status" className="text-sm">{children}</p>
    {detail ? <p className="mt-1 text-xs leading-6 text-muted-foreground">{detail}</p> : null}
  </div>;
}
