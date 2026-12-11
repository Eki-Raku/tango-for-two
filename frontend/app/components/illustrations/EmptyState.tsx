import { type CSSProperties, type ReactNode } from "react";
import { redSealStyle } from "~/design-system/styles/registry";

/**
 * Game empty-state illustrations — resolved through the active StylePack
 * (Red Seal fine-line editorial ink & watercolor vignettes with dedicated
 * Light and Dark theme plates).
 */

export type EmptyStateType = "empty-chat" | "empty-memory" | "empty-diary";

const CONFIG: Record<EmptyStateType, { key: "emptyChat" | "emptyMemory" | "emptyDiary"; title: string; description: string }> = {
  "empty-chat": {
    key: "emptyChat",
    title: "还没有对话",
    description: "",
  },
  "empty-memory": {
    key: "emptyMemory",
    title: "暂无记忆",
    description: "",
  },
  "empty-diary": {
    key: "emptyDiary",
    title: "暂无日记",
    description: "",
  },
};

type IllustrationProps = {
  type: EmptyStateType;
  /** Display width in px; height scales cleanly at 4:3. Default 220. */
  width?: number;
  className?: string;
};

/**
 * Renders the Light/Dark theme-adapted spot illustration without hydration
 * mismatch using Tailwind's `.dark` class switcher.
 */
export function EmptyStateIllustration({
  type,
  width = 220,
  className,
}: IllustrationProps) {
  const pair = redSealStyle.illustrations[CONFIG[type].key];
  const height = Math.round((width * 165) / 220);
  const sharedClass = `pointer-events-none select-none ${className ?? ""}`.trim();
  return (
    <>
      <img
        src={pair.light}
        alt=""
        width={width}
        height={height}
        className={`block dark:hidden ${sharedClass}`}
        aria-hidden
        draggable={false}
      />
      <img
        src={pair.dark}
        alt=""
        width={width}
        height={height}
        className={`hidden dark:block ${sharedClass}`}
        aria-hidden
        draggable={false}
      />
    </>
  );
}

type Props = {
  type: EmptyStateType;
  /** Override the default title. */
  title?: string;
  /** Override the default description. */
  description?: string;
  /** Action area (buttons, links, etc.) rendered below the text. */
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Illustration display width in px; height auto-scales. Default 220. */
  illustrationWidth?: number;
};

/**
 * Drop-in empty-state component. Renders the matching dual-theme illustration
 * plus a title/description line, with optional action children below.
 */
export function EmptyState({
  type,
  title,
  description,
  children,
  className,
  style,
  illustrationWidth = 220,
}: Props) {
  const config = CONFIG[type];
  const resolvedDescription = description ?? config.description;
  return (
    <div
      className={`flex flex-col items-center justify-center gap-4 py-12 text-center ${className ?? ""}`}
      style={style}
    >
      <EmptyStateIllustration type={type} width={illustrationWidth} />
      <div className="space-y-1">
        <p className="text-base font-semibold text-foreground">{title ?? config.title}</p>
        {resolvedDescription ? <p className="text-sm text-muted-foreground">{resolvedDescription}</p> : null}
      </div>
      {children}
    </div>
  );
}

export default EmptyState;
