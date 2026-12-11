import { T2Label } from "~/components/ui/t2-label";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Check, Search } from "lucide-react";
import { Popover } from "radix-ui";
import { T2Button } from "./t2-button";
import { T2Input } from "./t2-input";

export type T2ComboboxOption = { value: string; label: string; detail?: string };
export type T2ComboboxProps = {
  id?: string;
  /** 模型 ID 等开放值：输入即为值，建议列表只辅助选型。 */
  allowCustom?: boolean;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly T2ComboboxOption[];
  label: ReactNode;
  placeholder?: string;
  error?: string;
  emptyLabel?: string;
  disabled?: boolean;
  filterOptions?: (options: readonly T2ComboboxOption[], query: string) => readonly T2ComboboxOption[];
};

/** 可搜索单选；保留真实 value，只有明确选中时才提交。焦点始终留在输入框。 */
export function T2Combobox({ id: suppliedId, allowCustom = false, value, onValueChange, options, label, placeholder, error, disabled, filterOptions, emptyLabel = "没有匹配的选项" }: T2ComboboxProps) {
  const autoId = useId();
  const id = suppliedId || autoId;
  const listId = `${id}-options`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const menu = useRef<HTMLDivElement>(null);
  const selected = options.find(option => option.value === value);
  const filtered = filterOptions ? filterOptions(options, query) : options.filter(option =>
    `${option.label} ${option.value} ${option.detail ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const close = () => { setOpen(false); setQuery(""); setActive(-1); };
  const expand = () => { if (!disabled) { setOpen(true); setQuery(""); setActive(-1); } };
  const commit = (index: number) => {
    const option = filtered[index];
    if (!option) return;
    onValueChange(option.value);
    close();
  };
  useLayoutEffect(() => {
    const option = menu.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (!open || !option || !menu.current) return;
    if (option.offsetTop < menu.current.scrollTop) menu.current.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > menu.current.scrollTop + menu.current.clientHeight)
      menu.current.scrollTop = option.offsetTop + option.offsetHeight - menu.current.clientHeight;
  }, [open, active]);

  return <Popover.Root open={open && !disabled} onOpenChange={next => { if (!next) close(); }}>
    <div className="grid gap-2">
      <T2Label htmlFor={id} id={`${id}-label`} className="text-sm font-medium text-foreground">{label}</T2Label>
      <Popover.Anchor asChild>
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <T2Input id={id} role="combobox" aria-autocomplete="list" aria-expanded={open && !disabled}
            aria-controls={open && !disabled ? listId : undefined} aria-activedescendant={open && active >= 0 && filtered[active] ? `${id}-opt-${active}` : undefined}
            aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}
            value={allowCustom ? value : open && !disabled ? query : selected?.label || value} disabled={disabled} onFocus={expand} onBlur={close} onClick={() => { if (!open) expand(); }}
            onChange={event => { setQuery(event.target.value); if (allowCustom) onValueChange(event.target.value); setActive(-1); setOpen(true); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(); }
              else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
                event.preventDefault();
                if (!open) expand();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive(current => filtered.length ? Math.max(0, Math.min(filtered.length - 1, current < 0 ? (step > 0 ? 0 : filtered.length - 1) : current + step)) : -1);
              } else if (event.key === "Enter" && open) { event.preventDefault(); if (active >= 0) commit(active); else if (allowCustom) close(); }
              else if (event.key === "Tab") close();
            }} className="pl-9" placeholder={placeholder} autoComplete="off" />
        </div>
      </Popover.Anchor>
      {error ? <p id={`${id}-error`} className="text-xs text-destructive">{error}</p> : null}
    </div>
    <Popover.Portal>
      <Popover.Content ref={menu} id={listId} role="listbox" aria-labelledby={`${id}-label`}
        className="t2-combobox-menu surface-float p-2" sideOffset={8} collisionPadding={12}
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => { if (event.detail.originalEvent.target instanceof Element && event.detail.originalEvent.target.id === id) event.preventDefault(); }}
        onEscapeKeyDown={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
        {filtered.length ? filtered.map((option, index) => <T2Button key={option.value} id={`${id}-opt-${index}`}
          type="button" variant="ghost" role="option" tabIndex={-1} aria-selected={option.value === value}
          data-active={active === index ? "true" : undefined} className="t2-combobox-option h-auto w-full justify-between px-3 py-2 text-left"
          onPointerDown={event => event.preventDefault()} onPointerMove={() => setActive(index)} onClick={() => commit(index)}>
          <span className="min-w-0"><span className="block truncate text-sm">{option.label}</span>
            <span className="block truncate text-xs text-muted-foreground">{option.detail ?? option.value}</span></span>
          {option.value === value ? <Check className="size-4 shrink-0" aria-hidden="true" /> : null}
        </T2Button>) : <p role="status" className="px-3 py-5 text-center text-sm text-muted-foreground">{emptyLabel}</p>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
