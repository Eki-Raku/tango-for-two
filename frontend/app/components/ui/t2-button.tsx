import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "~/lib/utils";

/**
 * 按键变体（指南 G-C1）。外观全部来自 styles/t2/controls.css 的 .t2-key*：
 * - default：主操作，墨色面 + 信号色硬阴影。
 * - outline / secondary：普通按键，纸面 + 墨色硬阴影。
 * - destructive：危险操作，红字红边红阴影。
 * - ghost：平面键（图标、工具条），没有厚度。
 * - link：文字链接。
 * game / landing 是旧变体，保留名字以免调用处报错，外观并入主操作。
 */
const gameButtonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap text-sm font-medium disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "t2-key t2-key-primary",
        destructive: "t2-key t2-key-danger",
        outline: "t2-key",
        secondary: "t2-key",
        ghost: "t2-key-flat",
        link: "text-foreground underline decoration-[1.5px] underline-offset-4 hover:decoration-[3px]",
        game: "t2-key t2-key-primary tracking-wider",
        landing: "t2-key t2-key-primary",
      },
      size: {
        default: "h-10 px-4 py-2 has-[>svg]:px-3",
        sm: "h-9 gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-11 px-6 has-[>svg]:px-4",
        landing: "h-12 px-7",
        icon: "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/**
 * T² 统一按键。所有可点击的操作都用它，不写原生 <button>。
 * asChild 时把按键外观套到子元素（例如路由 Link）上。
 */
function T2Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof gameButtonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant ?? "default"}
      className={cn(gameButtonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { T2Button, gameButtonVariants };
