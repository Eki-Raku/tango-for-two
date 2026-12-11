import * as React from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { DayPicker, getDefaultClassNames } from "react-day-picker";

import { T2Button, gameButtonVariants } from "~/components/ui/t2-button";
import { cn } from "~/lib/utils";

export type CalendarProps = React.ComponentProps<typeof DayPicker> & {
  buttonVariant?: React.ComponentProps<typeof T2Button>["variant"];
};

type CalendarDayButtonProps = React.ComponentProps<
  NonNullable<NonNullable<React.ComponentProps<typeof DayPicker>["components"]>["DayButton"]>
>;

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "label",
  buttonVariant = "ghost",
  formatters,
  components,
  ...props
}: CalendarProps) {
  const defaultClassNames = getDefaultClassNames();

  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      captionLayout={captionLayout}
      className={cn("group/calendar w-full bg-transparent p-0 [--cell-size:2.35rem]", className)}
      formatters={{
        formatMonthDropdown: (date) => date.toLocaleString("zh-CN", { month: "short" }),
        ...formatters,
      }}
      classNames={{
        root: cn("w-full", defaultClassNames.root),
        months: cn("relative flex w-full flex-col gap-3", defaultClassNames.months),
        month: cn("flex w-full flex-col gap-3", defaultClassNames.month),
        nav: cn("absolute inset-x-0 top-0 flex w-full items-center justify-between gap-2", defaultClassNames.nav),
        button_previous: cn(
          gameButtonVariants({ variant: buttonVariant, size: "icon" }),
          "size-8 rounded-none border border-transparent bg-transparent p-0 text-muted-foreground shadow-none hover:bg-accent/70 hover:text-foreground",
          defaultClassNames.button_previous
        ),
        button_next: cn(
          gameButtonVariants({ variant: buttonVariant, size: "icon" }),
          "size-8 rounded-none border border-transparent bg-transparent p-0 text-muted-foreground shadow-none hover:bg-accent/70 hover:text-foreground",
          defaultClassNames.button_next
        ),
        month_caption: cn("flex h-8 w-full items-center justify-center px-10", defaultClassNames.month_caption),
        caption_label: cn(
          "select-none text-sm font-semibold tracking-tight text-foreground",
          captionLayout === "label"
            ? ""
            : "flex h-8 items-center gap-1 rounded-none px-3 [&>svg]:size-3.5 [&>svg]:text-muted-foreground",
          defaultClassNames.caption_label
        ),
        dropdowns: cn("flex h-8 items-center justify-center gap-1.5 text-sm font-medium", defaultClassNames.dropdowns),
        dropdown_root: cn(
          "surface-input relative rounded-none px-1 transition-colors has-focus:border-ring has-focus:ring-[3px] has-focus:ring-ring/35",
          defaultClassNames.dropdown_root
        ),
        dropdown: cn("absolute inset-0 opacity-0", defaultClassNames.dropdown),
        months_dropdown: cn("min-w-[4.75rem]", defaultClassNames.months_dropdown),
        years_dropdown: cn("min-w-[5.35rem]", defaultClassNames.years_dropdown),
        month_grid: cn("w-full border-collapse", defaultClassNames.month_grid),
        weekdays: cn("grid grid-cols-7 gap-1.5", defaultClassNames.weekdays),
        weekday: cn("py-1 text-center text-[11px] font-normal tracking-[0.08em] text-muted-foreground", defaultClassNames.weekday),
        week: cn("mt-1 grid grid-cols-7 gap-1.5", defaultClassNames.week),
        day: cn("group/day relative flex items-center justify-center p-0 text-center", defaultClassNames.day),
        day_button: cn(
          "flex h-[var(--cell-size)] w-[var(--cell-size)] items-center justify-center rounded-none text-[13px] font-medium leading-none text-foreground/82 transition-colors",
          defaultClassNames.day_button
        ),
        selected: cn("bg-transparent text-inherit shadow-none", defaultClassNames.selected),
        today: cn(
          "before:pointer-events-none before:absolute before:inset-[0.18rem] before:ring-1 before:ring-ring/60 before:content-[''] data-[selected=true]:before:hidden",
          defaultClassNames.today
        ),
        outside: cn("text-muted-foreground opacity-100", defaultClassNames.outside),
        disabled: cn("text-muted-foreground/28 opacity-40", defaultClassNames.disabled),
        hidden: cn("invisible", defaultClassNames.hidden),
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation, className: iconClassName, ...iconProps }) => {
          if (orientation === "left") {
            return <ChevronLeft className={cn("size-4", iconClassName)} {...iconProps} />;
          }

          if (orientation === "right") {
            return <ChevronRight className={cn("size-4", iconClassName)} {...iconProps} />;
          }

          return <ChevronDown className={cn("size-4", iconClassName)} {...iconProps} />;
        },
        DayButton: CalendarDayButton,
        ...components,
      }}
      {...props}
    />
  );
}

function CalendarDayButton({ className, day, modifiers, ...props }: CalendarDayButtonProps) {
  const ref = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  return (
    <T2Button
      ref={ref}
      variant="ghost"
      size="icon"
      data-day={day.date.toLocaleDateString()}
      data-selected-single={
        modifiers.selected && !modifiers.range_start && !modifiers.range_end && !modifiers.range_middle
      }
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      className={cn(
        "size-auto h-[var(--cell-size)] w-[var(--cell-size)] min-w-[var(--cell-size)] rounded-none border border-transparent bg-transparent p-0 font-medium shadow-none group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:ring-[3px] group-data-[focused=true]/day:ring-ring/35 data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground data-[range-start=true]:rounded-l-full data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-end=true]:rounded-r-full data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground dark:hover:text-foreground",
        className
      )}
      {...props}
    />
  );
}

export { Calendar, CalendarDayButton };
