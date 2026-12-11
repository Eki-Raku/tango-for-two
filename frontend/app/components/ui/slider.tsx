import * as React from "react"

import { cn } from "~/lib/utils"

type SliderProps = Omit<React.ComponentProps<"input">, "value" | "defaultValue" | "onChange" | "type"> & {
  value?: number[]
  defaultValue?: number[]
  onValueChange?: (value: number[]) => void
  /** 在右侧用等宽字显示 `当前 / 最大`；传函数可自定义文字。 */
  showValue?: boolean | ((value: number) => string)
}

/**
 * T² 滑块（指南 G-C7）：3px 细轨道，已填充部分墨色，方形拇指带硬阴影，拖动时按下去。
 * 保留原生 range 以获得键盘与读屏支持；value 沿用数组形式兼容旧调用。
 */
function Slider({
  value,
  defaultValue,
  min = 0,
  max = 100,
  step = 1,
  onValueChange,
  showValue = false,
  className,
  style,
  ...props
}: SliderProps) {
  const current = Number(value?.[0] ?? defaultValue?.[0] ?? min)
  const span = Number(max) - Number(min)
  const percent = span > 0 ? ((current - Number(min)) / span) * 100 : 0
  const input = (
    <input
      data-slot="slider"
      type="range"
      min={min}
      max={max}
      step={step}
      value={current}
      onChange={(e) => onValueChange?.([Number(e.target.value)])}
      className={cn("t2-range w-full", className)}
      style={{ ...style, "--range-p": `${percent}%` } as React.CSSProperties}
      {...props}
    />
  )
  if (!showValue) return input
  return (
    <div className="t2-range-row">
      {input}
      <output className="t2-range-value" aria-hidden="true">
        {typeof showValue === "function" ? showValue(current) : `${current} / ${max}`}
      </output>
    </div>
  )
}

export { Slider }
