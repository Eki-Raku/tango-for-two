import { SceneLink as Link } from "~/components/transition/SceneCut";
import { useAccess } from "~/features/access/AccessProvider";

import { Avatar, AvatarFallback, AvatarImage } from "~/components/ui/avatar";

export type ChatMessageAvatarProps = {
  role: "user" | "assistant";
  visible: boolean;
  src: string;
  label: string;
  fallback: string;
  fallbackHref?: string;
  tabIndex?: number;
};

export function ChatMessageAvatar({ role, visible, src, label, fallback, fallbackHref, tabIndex }: ChatMessageAvatarProps) {
  const { canVisit } = useAccess();
  if (!visible) {
    return (
      <span
        className="size-9 shrink-0"
        data-chat-avatar-placeholder={role}
        aria-hidden="true"
      />
    );
  }

  const avatar = (
    <Avatar
      className="size-9 shrink-0 border"
      data-chat-avatar={role}
    >
      {src ? <AvatarImage src={src} alt={label} className="object-cover" /> : null}
      <AvatarFallback className="bg-[var(--t2-surface-soft)] text-xs font-medium text-[var(--t2-ink-2)]">
        {fallback}
      </AvatarFallback>
    </Avatar>
  );
  if (fallbackHref && canVisit(fallbackHref)) {
    const targetLabel = role === "user" ? "个人中心" : "角色管理";
    return (
      <Link
        to={fallbackHref}
        tabIndex={tabIndex}
        data-chat-row-action
        className="shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--t2-accent)]"
        aria-label={`打开${targetLabel}`}
        title={`点击进入${targetLabel}`}
      >
        {avatar}
      </Link>
    );
  }
  return avatar;
}
