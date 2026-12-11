import * as React from "react";

import { cn } from "~/lib/utils";

export type T2SegmentOption<T extends string> = { value: T; label: React.ReactNode; disabled?: boolean };

type T2SegmentProps<T extends string> = {
  value: T;
  options: readonly T2SegmentOption<T>[];
  onValueChange: (value: T) => void;
  /** 读屏用的组名；页面上已有可见标题时用 aria-labelledby。 */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
};

/**
 * T² 分段选择（指南 G-C4）：相连格子，墨色选中块滑到新位置（220ms 回弹）。
 * role="radiogroup"，只有选中项可 Tab 聚焦，←→ / ↑↓ 切换并立即生效。
 */
export function T2Segment<T extends string>({ value, options, onValueChange, className, ...aria }: T2SegmentProps<T>) {
  const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));

  /** 方向键在可用项之间循环移动，并把焦点跟过去。 */
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    for (let offset = 1; offset <= options.length; offset += 1) {
      const index = (selectedIndex + delta * offset + options.length) % options.length;
      if (options[index].disabled) continue;
      onValueChange(options[index].value);
      itemRefs.current[index]?.focus();
      return;
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={aria["aria-label"]}
      aria-labelledby={aria["aria-labelledby"]}
      className={cn("t2-segment", className)}
      style={{ "--seg-n": options.length, "--seg-i": selectedIndex } as React.CSSProperties}
      onKeyDown={handleKeyDown}
    >
      <span className="t2-segment-thumb t2-motion-safe" aria-hidden="true" />
      {options.map((option, index) => (
        <button
          key={option.value}
          ref={(node) => { itemRefs.current[index] = node; }}
          type="button"
          role="radio"
          aria-checked={index === selectedIndex}
          tabIndex={index === selectedIndex ? 0 : -1}
          disabled={option.disabled}
          className="t2-segment-item"
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
