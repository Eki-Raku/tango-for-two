import type { ReactNode } from "react";
import { useAccess } from "./AccessProvider";

/** 原生 disabled 约束表单操作，阅读和页面导航留在外层。 */
export function AccessActions({ permission, children, className, disabled = false }: { permission: string; children: ReactNode; className?: string; disabled?: boolean }) {
  const { can } = useAccess();
  return <fieldset disabled={disabled || !can(permission)} className={className} style={{ minWidth: 0 }}>{children}</fieldset>;
}
