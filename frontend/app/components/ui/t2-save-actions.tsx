import { createContext, useContext, useEffect } from "react";
import { T2Button } from "./t2-button";

export const SaveStateContext = createContext<((group: string, pending: boolean) => void) | null>(null);

type Props = {
  dirty: boolean;
  busy: boolean;
  busyLabel?: string;
  disabled?: boolean;
  label: string;
  onSave: () => void;
  onReset: () => void;
};

/** 每个持久化分组独立显示保存状态，不暗示跨接口事务。 */
export function T2SaveActions({ dirty, busy, busyLabel = "正在保存…", disabled, label, onSave, onReset }: Props) {
  const report = useContext(SaveStateContext);
  useEffect(() => {
    report?.(label, dirty || busy);
    return () => report?.(label, false);
  }, [report, label, dirty, busy]);
  return <footer role="group" className="t2-save-actions" aria-label={`${label}操作`}>
    <span className="t2-save-state" data-dirty={dirty} role="status">
      {busy ? busyLabel : dirty ? "有未保存的修改" : "已保存"}
    </span>
    <div className="flex flex-wrap gap-2">
      <T2Button type="button" variant="ghost" disabled={busy || !dirty} onClick={onReset}>还原</T2Button>
      <T2Button type="button" disabled={busy || disabled || !dirty} onClick={onSave}>{label}</T2Button>
    </div>
  </footer>;
}
