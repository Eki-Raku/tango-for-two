import type { ComponentProps } from "react";

/** 保留原生命名关联；标题和说明不把点击转发给控件。 */
export function T2Label({ onClick, ...props }: ComponentProps<"label">) {
  return <label {...props} onClick={event => {
    onClick?.(event);
    const target = event.target;
    if (!(target instanceof Element) || !target.closest("input, textarea, select, button, a[href]")) {
      event.preventDefault();
    }
  }} />;
}
