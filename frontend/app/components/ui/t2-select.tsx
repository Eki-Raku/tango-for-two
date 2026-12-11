import * as React from "react";
import { Popover } from "radix-ui";

import { cn } from "~/lib/utils";

export type T2SelectOption<T extends string> = {
  value: T;
  label: string;
  /** 右侧等宽小字，例如快捷编号或数量。 */
  detail?: string;
  disabled?: boolean;
};

type T2SelectProps<T extends string> = {
  value: T | undefined;
  options: readonly T2SelectOption<T>[];
  onValueChange: (value: T) => void;
  placeholder?: string;
  missingValueLabel?: string;
  optionLayout?: "inline" | "stacked";
  disabled?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-invalid"?: boolean;
};

/**
 * T² 下拉（指南 G-C3）：自绘的 select-only combobox。
 * 键盘：↑↓ 移动高亮，Enter/Space 选中，Esc 收起，Tab 收起并移走焦点；点外部收起。
 */
export function T2Select<T extends string>({
  value,
  options,
  onValueChange,
  placeholder = "请选择",
  missingValueLabel,
  optionLayout = "inline",
  disabled = false,
  id,
  className,
  ...aria
}: T2SelectProps<T>) {
  const autoId = React.useId();
  const baseId = id || autoId;
  const listId = `${baseId}-list`;
  const menuRef = React.useRef<HTMLUListElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  // 只滚动列表自身，避免键盘高亮移到屏外或牵动整个页面。
  React.useLayoutEffect(() => {
    if (!open || active < 0) return;
    const menu = menuRef.current;
    const option = menu?.children[active] as HTMLElement | undefined;
    if (!menu || !option) return;
    const item = option.getBoundingClientRect();
    const bounds = menu.getBoundingClientRect();
    if (item.top < bounds.top) menu.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) menu.scrollTop += item.bottom - bounds.bottom;
  }, [open, active]);

  /** 打开菜单并把高亮放在当前值上（没有值时放在第一个可选项）。 */
  const openMenu = () => {
    if (disabled) return;
    setActive(selectedIndex >= 0 ? selectedIndex : options.findIndex((option) => !option.disabled));
    setOpen(true);
  };

  /** 选中某一项并收起；禁用项忽略。 */
  const commit = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    onValueChange(option.value);
    setOpen(false);
  };

  /** 从 from 出发沿 step 方向找下一个可选项，到头停住。 */
  const step = (from: number, delta: 1 | -1) => {
    for (let index = from + delta; index >= 0 && index < options.length; index += delta) {
      if (!options[index].disabled) return index;
    }
    return from;
  };

  /** 触发键上的键盘操作。 */
  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => step(current, event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? step(-1, 1) : step(options.length, -1));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      commit(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div className={cn("t2-select w-full", className)} data-open={open ? "true" : undefined}>
          <button
            ref={triggerRef}
            type="button"
            id={baseId}
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={open && active >= 0 ? `${baseId}-opt-${active}` : undefined}
            aria-label={aria["aria-label"]}
            aria-labelledby={aria["aria-labelledby"]}
            aria-invalid={aria["aria-invalid"] || undefined}
            disabled={disabled}
            className="t2-field t2-select-trigger h-10 px-3.5 text-sm"
            onClick={() => (open ? setOpen(false) : openMenu())}
            onKeyDown={handleKeyDown}
          >
            <span className={cn("min-w-0 truncate", !selected && "text-muted-foreground")}>{selected?.label ?? (value && missingValueLabel ? missingValueLabel : placeholder)}</span>
            <i className="t2-select-caret" aria-hidden="true" />
          </button>
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content asChild align="start" sideOffset={6} collisionPadding={12}
          onInteractOutside={event => {
            // 触发按钮自己切换展开态，避免外点关闭后同一点击又把菜单打开。
            const target = event.detail.originalEvent.target;
            if (target instanceof Node && triggerRef.current?.contains(target)) event.preventDefault();
          }}
          onOpenAutoFocus={event => event.preventDefault()}
          onCloseAutoFocus={event => event.preventDefault()}
          onEscapeKeyDown={event => { event.preventDefault(); event.stopPropagation(); setOpen(false); }}>
          <ul ref={menuRef} id={listId} role="listbox" aria-labelledby={baseId} className="t2-select-menu">
            {options.map((option, index) => (
              <li
                key={option.value}
                id={`${baseId}-opt-${index}`}
                role="option"
                aria-selected={option.value === value}
                aria-disabled={option.disabled || undefined}
                data-active={index === active ? "true" : undefined}
                className={cn("t2-select-option", optionLayout === "stacked" && "flex-col !items-start !gap-1")}
                onPointerEnter={() => !option.disabled && setActive(index)}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => commit(index)}
              >
                <span className={cn("min-w-0", optionLayout === "stacked" ? "w-full break-all whitespace-normal" : "truncate")}>{option.label}</span>
                {option.detail ? <span className={cn("t2-select-detail", optionLayout === "stacked" && "w-full whitespace-normal")}>{option.detail}</span> : null}
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
