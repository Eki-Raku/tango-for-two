import type { ComponentProps } from "react";

type Choice<T extends string> = { value: T; label: string; detail: string };

export function T2RadioInput(props: Omit<ComponentProps<"input">, "className" | "type">) {
  return <input {...props} type="radio" className="sr-only" />;
}

/**
 * 带说明的单选卡片：选项需要一两句解释时用它；只有短标签时用 T2Segment。
 * 原生 radio 保留键盘与表单语义；薄铭牌的稳定浅底与局部渗墨分别绘制。
 */
export function RadioCardGroup<T extends string>({ legend, name, choices, value, onChange, disabled }: {
  legend: string; name: string; choices: readonly Choice<T>[]; value: T | undefined;
  onChange: (value: T) => void; disabled?: boolean;
}) {
  return <fieldset disabled={disabled} className="grid gap-2 disabled:opacity-50 sm:grid-cols-3">
    <legend className="sr-only">{legend}</legend>
    {choices.map(choice => <label key={choice.value} data-checked={value === choice.value ? "true" : undefined}
      className="t2-choice t2-selection-radio min-h-24 sm:p-4">
      <T2RadioInput name={name} value={choice.value} checked={value === choice.value}
        onChange={() => onChange(choice.value)} />
      <span className="min-w-0"><span className="block font-display text-base text-foreground">{choice.label}</span>
        <span className="mt-2 block text-xs leading-5 text-muted-foreground">{choice.detail}</span></span>
    </label>)}
  </fieldset>;
}
