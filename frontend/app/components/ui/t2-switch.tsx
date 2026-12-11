import * as React from "react";

import { triggerT2Foley, triggerT2Haptic } from "~/lib/sound-haptics";
import { cn } from "~/lib/utils";

type T2SwitchProps = Omit<React.ComponentProps<"button">, "onChange"> & {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
};

/**
 * T² 薄轨道开关。文字、焦点与 48×44 命中区域固定，反馈留在轨道内。
 * role="switch"，Space/Enter 由原生按钮处理；原有受控与取消点击契约保持不变。
 */
function T2Switch({ checked, onCheckedChange, className, disabled, onClick, children, ...props }: T2SwitchProps) {
  /** 点击切换；调用方 preventDefault 时不切换。 */
  const handleClick: React.MouseEventHandler<HTMLButtonElement> = (event) => {
    onClick?.(event);
    if (!event.defaultPrevented && !disabled) {
      triggerT2Haptic("switch");
      triggerT2Foley("switch");
      onCheckedChange?.(!checked);
    }
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      data-slot="t2-checkbox"
      data-variant="switch"
      className={cn("t2-switch t2-selection-switch", className)}
      onClick={handleClick}
      {...props}
    >
      <span className="t2-switch-track" aria-hidden="true" />
      <span className="t2-switch-thumb pointer-events-none top-1/2 -translate-y-1/2" aria-hidden="true">
        <span className="t2-rocker-paddle">
          <span className="t2-rocker-half t2-rocker-half-off" />
          <span className="t2-rocker-ridge" />
          <span className="t2-rocker-half t2-rocker-half-on" />
        </span>
      </span>
      {children}
    </button>
  );
}

export { T2Switch };
