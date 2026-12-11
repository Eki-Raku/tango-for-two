import * as React from "react";

import { T2Switch } from "~/components/ui/t2-switch";
import { cn } from "~/lib/utils";

type T2CheckboxProps = Omit<React.ComponentProps<"button">, "onChange"> & {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** switch 为旧写法，等同于直接使用 T2Switch。 */
  variant?: "box" | "switch";
};

/**
 * T² 复选框（指南 G-C6）：方框，勾选后实心墨色并画信号黄的勾。
 * 用 role="checkbox" 的按钮实现，读屏与键盘行为等同原生复选框。
 */
function T2Checkbox({
  checked,
  onCheckedChange,
  variant = "box",
  className,
  disabled,
  onClick,
  children,
  ...props
}: T2CheckboxProps) {
  if (variant === "switch") {
    return (
      <T2Switch checked={checked} onCheckedChange={onCheckedChange} className={className} disabled={disabled} onClick={onClick} {...props}>
        {children}
      </T2Switch>
    );
  }

  /** 点击切换；调用方 preventDefault 时不切换。 */
  const handleClick: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    onClick?.(event);
    if (!event.defaultPrevented && !disabled) onCheckedChange?.(!checked);
  };

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      data-slot="t2-checkbox"
      data-variant="box"
      className={cn("t2-check t2-motion-safe", className)}
      onClick={handleClick}
      {...props}
    >
      {children}
    </button>
  );
}

export { T2Checkbox };
