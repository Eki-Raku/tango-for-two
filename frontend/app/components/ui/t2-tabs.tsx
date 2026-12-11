import { useId, useRef, type ReactNode, type KeyboardEvent } from "react";
import { cn } from "~/lib/utils";

type Option<T extends string> = { value: T; label: ReactNode; disabled?: boolean; badge?: ReactNode; panelId?: string };

/** Controlled tabs: URLs/guards own selection; arrows/Home/End activate an enabled item. */
export function T2Tabs<T extends string>({ value, options, onValueChange, className, id, panelId, orientation, "aria-label": label }: {
  value: T; options: readonly Option<T>[]; onValueChange: (value: T) => void;
  className?: string; id?: string; panelId?: string; orientation?: "horizontal" | "vertical"; "aria-label": string;
}) {
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const firstEnabled = options.findIndex(option => !option.disabled);
  const selectedIndex = options.findIndex(option => option.value === value && !option.disabled);
  const focusIndex = selectedIndex < 0 ? firstEnabled : selectedIndex;
  function keyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    // Existing callers accept both axes; an explicit orientation follows its visual axis.
    if (orientation === "vertical" && ["ArrowLeft", "ArrowRight"].includes(event.key)
      || orientation === "horizontal" && ["ArrowUp", "ArrowDown"].includes(event.key)) return;
    const delta = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
    if (!delta && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const start = event.key === "Home" ? -1 : event.key === "End" ? options.length : index;
    const direction = event.key === "End" ? -1 : delta || 1;
    for (let step = 1; step <= options.length; step++) {
      const next = (start + direction * step + options.length) % options.length;
      if (options[next].disabled) continue;
      refs.current[next]?.focus(); refs.current[next]?.click(); return;
    }
  }
  return <div id={baseId} role="tablist" aria-orientation={orientation ?? "horizontal"} aria-label={label} className={cn("t2-tabs", className)}>
    {options.map((option, index) => <button key={option.value} ref={node => { refs.current[index] = node; }}
      id={`${baseId}-${option.value}`} aria-controls={option.panelId ?? panelId}
      type="button" role="tab" aria-selected={value === option.value} disabled={option.disabled}
      tabIndex={index === focusIndex ? 0 : -1} className="t2-selection-tab"
      onKeyDown={event => keyDown(event, index)} onClick={() => onValueChange(option.value)}>
      {option.label}{option.badge != null && <span className="t2-selection-badge">{option.badge}</span>}
    </button>)}
  </div>;
}
