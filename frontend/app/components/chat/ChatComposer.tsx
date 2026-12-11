import { ArrowUp, SmilePlus, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Textarea } from "~/components/ui/textarea";
import { T2Button } from "~/components/ui/t2-button";
import { T2Segment } from "~/components/ui/t2-segment";
import { UserStickerPanel } from "./UserStickerPanel";
import { ChatPhotoPicker } from "./ChatPhotoPicker";
import type { ChatImage } from "~/lib/api/user-stickers";
import type { RoleSticker } from "~/lib/api/role.types";
import { cn } from "~/lib/utils";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { useAccess } from "~/features/access/AccessProvider";

const MAX_LINES = 5;


type ChatComposerProps = {
  sceneMode?: boolean;
  messageType?: "text" | "action";
  onMessageTypeChange?: (type: "text" | "action") => void;
  value: string;
  actionValue?: string;
  onActionChange?: (value: string) => void;
  conversationKey?: string;
  focusRequest?: number;
  onChange: (value: string) => void;
  onSend: () => void;
  disabled?: boolean;
  stickerLibraryDisabled?: boolean;
  isSending?: boolean;
  onBlur?: () => void;
  placeholder?: string;
  actionPlaceholder?: string;
  roleId?: number;
  backendPath?: string;
  onSendSticker?: (sticker: RoleSticker | ChatImage) => Promise<boolean | "quote-unavailable">;
};

export function measureChatComposerHeight({
  lineHeight,
  scrollHeight,
  maxLines = MAX_LINES,
}: {
  lineHeight: number;
  scrollHeight: number;
  maxLines?: number;
}) {
  const verticalPadding = 10;
  const singleLineHeight = Math.ceil(lineHeight + verticalPadding);
  const maxHeight = lineHeight * maxLines + verticalPadding;
  const height = Math.min(Math.max(scrollHeight, singleLineHeight), maxHeight);

  return {
    height,
    isMultiline: scrollHeight > singleLineHeight + 2,
    overflowY: scrollHeight > maxHeight ? "auto" : "hidden",
  } as const;
}

const CHAT_COMPOSER_TEXTAREA_CLASS = "min-h-[34px] min-w-0 w-full resize-none bg-transparent border-0 py-[5px] px-3 text-base leading-6 placeholder:text-[var(--t2-ink-2)] outline-none disabled:opacity-50 focus-visible:ring-0 focus-visible:border-transparent";

export function getChatComposerLayout(isMultiline: boolean) {
  return {
    composerClassName: cn(
      // 输入区随内容增长，保留发送与附件的触控空间。
      "chat-composer flex gap-2",
      "flex-col",
    ),
    textareaClassName: cn(
      CHAT_COMPOSER_TEXTAREA_CLASS,
      "flex-none",
    ),
    actionsClassName: cn(
      "chat-composer-tools flex shrink-0 flex-wrap items-center gap-2",
      "w-full justify-between",
    ),
    actionsGroupClassName: "flex items-center gap-2",
  };
}

export function shouldSubmitChatComposerKey({
  key,
  keyCode,
  isComposing,
  shiftKey,
}: {
  key: string;
  keyCode?: number;
  isComposing?: boolean;
  shiftKey: boolean;
}): boolean {
  return key === "Enter" && !shiftKey && !isComposing && keyCode !== 229;
}

export function ChatComposer({
  sceneMode = false,
  messageType,
  onMessageTypeChange,
  value,
  actionValue,
  onActionChange,
  conversationKey,
  focusRequest,
  onChange,
  onSend,
  disabled = false,
  stickerLibraryDisabled = disabled,
  isSending = false,
  onBlur,
  placeholder = "你想说什么...",
  actionPlaceholder = "描述你的动作…",
  roleId,
  backendPath,
  onSendSticker,
}: ChatComposerProps) {
  const access = useAccess();
  const canViewAccountStickers = access.can("chat.stickers.view");
  const canViewRoleStickers = access.can("roles.stickers.view");
  const canViewStickers = canViewAccountStickers || canViewRoleStickers;
  const composerRef = useRef<HTMLDivElement | null>(null);
  const captureOwner = useUiRequestOwner(roleId ?? 0, backendPath, Boolean(roleId));
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [internalActionValue, setInternalActionValue] = useState("");
  const [internalMessageType, setInternalMessageType] = useState<"text" | "action">("text");
  const resolvedActionValue = actionValue ?? internalActionValue;
  const handleActionChange = (next: string) => {
    if (onActionChange) onActionChange(next);
    else setInternalActionValue(next);
  };

  useEffect(() => {
    setInternalMessageType("text");
  }, [conversationKey, sceneMode]);

  const activeMessageType: "text" | "action" = sceneMode
    ? (messageType ?? internalMessageType)
    : "text";
  const handleMessageTypeChange = (next: "text" | "action") => {
    if (onMessageTypeChange) onMessageTypeChange(next);
    setInternalMessageType(next);
  };

  const isActionMode = activeMessageType === "action";
  const activeValue = isActionMode ? resolvedActionValue : value;
  const handleActiveChange = isActionMode ? handleActionChange : onChange;
  const activePlaceholder = isActionMode ? actionPlaceholder : placeholder;
  const activeAriaLabel = isActionMode ? "动作输入" : "聊天输入";

  const speechDraft = value.trim();
  const actionDraft = sceneMode ? resolvedActionValue.trim() : "";
  const counterpartType: "text" | "action" = isActionMode ? "text" : "action";
  const counterpartLabel = isActionMode ? "说话" : "动作";
  const counterpartDraft = isActionMode ? speechDraft : actionDraft;
  const hasCounterpartDraft = sceneMode && counterpartDraft.length > 0;


  useEffect(() => {
    if (focusRequest) textareaRef.current?.focus();
  }, [focusRequest]);

  const [isMultiline, setIsMultiline] = useState(false);


  const [stickerPickerOpen, setStickerPickerOpen] = useState(false);


  useEffect(() => {
    setStickerPickerOpen(false);
  }, [roleId, backendPath, captureOwner, canViewStickers]);

  useEffect(() => {
    if (!stickerPickerOpen) return;
    const close = (event: PointerEvent) => {
      if (!composerRef.current?.contains(event.target as Node)) setStickerPickerOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [stickerPickerOpen]);

  const toggleStickerPicker = () => {
    if (!roleId || !canViewStickers || stickerLibraryDisabled || isSending) return;
    setStickerPickerOpen(open => !open);
  };

  const resize = useCallback(() => {
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const el = textareaRef.current;
    if (!el) {
      setIsMultiline(false);
      return;
    }
    el.style.height = "auto";
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
    const next = measureChatComposerHeight({ lineHeight: lh, scrollHeight: el.scrollHeight, maxLines: MAX_LINES });
    // 极低视口下为表情操作留空间，长草稿在输入区内部滚动。
    const height = stickerPickerOpen
      ? Math.min(next.height, Math.max(lh + 10, viewportHeight - 380))
      : next.height;
    el.style.height = `${height}px`;
    el.style.overflowY = el.scrollHeight > height ? "auto" : "hidden";
    setIsMultiline(next.isMultiline);
  }, [stickerPickerOpen]);

  useLayoutEffect(() => {
    resize();
  }, [activeValue, activeMessageType, sceneMode, resize]);

  useEffect(() => {
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
    };
  }, [resize]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (shouldSubmitChatComposerKey({
      key: e.key,
      keyCode: e.keyCode,
      isComposing: e.nativeEvent.isComposing,
      shiftKey: e.shiftKey,
    })) {
      e.preventDefault();
      onSend();
    }
  };

  const canSend = (speechDraft.length > 0 || actionDraft.length > 0) && !isSending && !disabled;
  const layout = getChatComposerLayout(isMultiline);
  const modeOptions = [
    {
      value: "text" as const,
      label: isActionMode && speechDraft ? (
        <span className="chat-composer-mode-option">
          <span>说话</span>
          <span className="chat-composer-mode-badge">· 已填</span>
        </span>
      ) : "说话",
    },
    {
      value: "action" as const,
      label: !isActionMode && actionDraft ? (
        <span className="chat-composer-mode-option">
          <span>动作</span>
          <span className="chat-composer-mode-badge">· 已填</span>
        </span>
      ) : "动作",
    },
  ];


  return (
    <div ref={composerRef} className="chat-composer-dock relative z-20 w-full">
      <div className="chat-composer-anchor relative">
        {stickerPickerOpen && roleId && canViewStickers ? <UserStickerPanel roleId={roleId} backendPath={backendPath}
          canViewAccount={canViewAccountStickers}
          canViewRole={canViewRoleStickers}
          canManage={access.can("chat.stickers.manage")}
          canSend={!disabled && !isSending}
          onClose={() => setStickerPickerOpen(false)} onSelect={sticker => {
            if (disabled || isSending) return;
            onSendSticker?.(sticker);
            setStickerPickerOpen(false);
          }} /> : null}
        <div
          data-multiline={isMultiline ? "true" : "false"}
          data-scene-mode={sceneMode ? "true" : undefined}
          data-composer-mode={activeMessageType}
          className={layout.composerClassName}
        >
          {hasCounterpartDraft ? (
            <div className="chat-composer-paired-draft" role="group" aria-label={`待发${counterpartLabel}草稿`}>
              <T2Button
                type="button"
                variant="ghost"
                size="sm"
                className="chat-composer-paired-jump h-8 min-w-0 flex-1 justify-start px-2"
                onClick={() => {
                  handleMessageTypeChange(counterpartType);
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
              >
                <span className="chat-composer-paired-tag">待发{counterpartLabel}</span>
                <span className="chat-composer-paired-preview">{counterpartDraft}</span>
              </T2Button>
              <T2Button
                type="button"
                variant="ghost"
                size="icon"
                className="chat-composer-paired-clear size-8 shrink-0"
                aria-label={`清空待发${counterpartLabel}`}
                onClick={() => {
                  if (counterpartType === "action") handleActionChange("");
                  else onChange("");
                }}
              >
                <X className="size-3.5" aria-hidden="true" />
              </T2Button>
            </div>
          ) : null}
          <Textarea
            ref={textareaRef}
            rows={1}
            value={activeValue}
            onChange={(e) => handleActiveChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={onBlur}
            disabled={disabled}
            placeholder={activePlaceholder}
            aria-label={activeAriaLabel}
            className={layout.textareaClassName}
          />
          <div className={layout.actionsClassName}>
            <div className={layout.actionsGroupClassName}>
              {roleId && onSendSticker ? <ChatPhotoPicker key={conversationKey} roleId={roleId} backendPath={backendPath}
                disabled={disabled || isSending} onSend={onSendSticker} /> : null}
              {roleId && onSendSticker && canViewStickers ? (
                <T2Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => void toggleStickerPicker()}
                  disabled={stickerLibraryDisabled || isSending}
                  aria-label="选择表情包"
                  aria-expanded={stickerPickerOpen}
                  className="size-11 shrink-0 text-[var(--t2-ink-2)] hover:text-[var(--t2-ink)] disabled:opacity-25"
                >
                  <SmilePlus className="size-4" />
                </T2Button>
              ) : null}
              {sceneMode ? (
                <T2Segment
                  aria-label="输入模式"
                  className="chat-composer-mode-switch"
                  value={activeMessageType}
                  onValueChange={handleMessageTypeChange}
                  options={modeOptions}
                />
              ) : null}
            </div>
            <span className="chat-composer-shortcut" aria-hidden="true">Enter 发送<span> / </span>Shift + Enter 换行</span>
            <T2Button
              type="button"
              variant="default"
              size="default"
              onPointerDown={(event) => event.preventDefault()}
              onClick={onSend}
              disabled={!canSend}
              aria-label="发送"
              className="chat-send-button h-11 shrink-0"
            >
              <span className="chat-send-label">发送</span><ArrowUp className="size-4" aria-hidden="true" />
            </T2Button>
          </div>
        </div>
      </div>
    </div>
  );
}
