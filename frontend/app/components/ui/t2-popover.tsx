import { useSyncExternalStore, type ComponentProps } from "react";
import { Popover } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "~/lib/utils";
import { T2Button } from "./t2-button";

const shortViewportQuery = "(min-width: 640px) and (max-height: 520px)";
const isShortViewport = () => window.matchMedia(shortViewportQuery).matches;
const serverViewport = () => false;
function subscribeViewport(onChange: () => void) {
  const query = window.matchMedia(shortViewportQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** 锚定触发按钮的轻量面板，保留碰撞避让、Escape 关闭与焦点返回。 */
export function T2PopoverContent({
  className, children, side = "top", align = "start", ...props
}: ComponentProps<typeof Popover.Content>) {
  const shortViewport = useSyncExternalStore(subscribeViewport, isShortViewport, serverViewport);
  // 横屏时沿按钮侧边展开，让面板可使用完整可视高度。
  const preferredSide = shortViewport && (side === "top" || side === "bottom") ? "right" : side;
  return <Popover.Portal>
    <Popover.Content side={preferredSide} align={align} sideOffset={12} collisionPadding={12}
      className={cn("t2-popover", className)} {...props}>
      {children}
      <Popover.Close asChild>
        <T2Button variant="ghost" size="icon" className="t2-popover-close size-11" aria-label="关闭面板">
          <X aria-hidden="true" />
        </T2Button>
      </Popover.Close>
    </Popover.Content>
  </Popover.Portal>;
}

export const T2Popover = Popover.Root;
export const T2PopoverTrigger = Popover.Trigger;

export function T2PopoverTitle(props: ComponentProps<"h2">) {
  return <h2 data-slot="sheet-title" {...props} />;
}

export function T2PopoverDescription(props: ComponentProps<"p">) {
  return <p data-slot="sheet-description" {...props} />;
}
