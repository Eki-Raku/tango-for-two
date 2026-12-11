import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { T2Button } from "~/components/ui/t2-button";
import { useShowErrorDetails } from "~/lib/error-details-preference";

export type T2ToastProps = {
  message: string;
  /** 安全结构化诊断详情；仅当设置页开启「展开错误详情」且 tone="error" 时渲染。 */
  detail?: string;
  /** 多少毫秒后自动收起；传 0 表示一直显示，直到手动关闭。 */
  durationMs?: number;
  /** info 显示黄色 OK 标签，error 显示红色 ERROR 标签。 */
  tone?: "info" | "error";
  onDismiss?: () => void;
  /** 在所在页面的文档流中显示，避免遮挡其工具栏。 */
  inline?: boolean;
  /** 顶部通知避开设置弹窗底部的保存与重试操作。 */
  placement?: "default" | "top";
  action?: { label: string; onClick: () => void };
};

/**
 * T² 便签提示条：暖纸/深炭便签卡片 + 等宽 1px 边框与静默状态点。
 * 桌面在右下角轻滑入场，手机在顶部安全区下方落下（样式见 styles/t2/controls.css 的 .t2-toast）。
 * 默认通过 portal 挂在 body 下，不占页面布局；inline 时在页面中占位；message 换成新的非空值时重新播放进场。
 */
export function T2Toast({ message, detail, durationMs, tone = "info", onDismiss, inline = false, placement = "default", action }: T2ToastProps) {
  const [phase, setPhase] = useState<"enter" | "visible" | "exit">("enter");
  const [showErrorDetails] = useShowErrorDetails();
  const dismissRef = useRef<(() => void) | null>(null);
  dismissRef.current = onDismiss ?? null;
  const visibleMs = durationMs ?? (tone === "error" ? 0 : 5000);

  useEffect(() => {
    if (!message) return;
    setPhase("enter");
    const enterTimer = requestAnimationFrame(() => setPhase("visible"));

    if (visibleMs <= 0) return () => cancelAnimationFrame(enterTimer);

    const dismissTimer = setTimeout(() => setPhase("exit"), visibleMs);
    return () => {
      cancelAnimationFrame(enterTimer);
      clearTimeout(dismissTimer);
    };
  }, [message, visibleMs]);

  useEffect(() => {
    if (phase !== "exit") return;
    const timer = setTimeout(() => dismissRef.current?.(), 300);
    return () => clearTimeout(timer);
  }, [phase]);

  if (!message) return null;

  const toast = (
    <div className="t2-toast-dock z-[var(--t2-z-toast,80)]" data-placement={inline ? "inline" : placement === "top" ? "top" : "floating"}>
      <div role={tone === "error" ? "alert" : "status"} aria-live={tone === "error" ? "assertive" : "polite"} className="t2-toast t2-motion-safe" data-phase={phase} data-tone={tone}>
        <span className="t2-toast-dot" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="t2-toast-message">{message}</span>
          {tone === "error" && showErrorDetails && detail ? (
            <code className="t2-toast-detail">{detail}</code>
          ) : null}
        </span>
        {action && <T2Button variant="ghost" size="sm" onClick={action.onClick}>{action.label}</T2Button>}
        <T2Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => { if (dismissRef.current) dismissRef.current(); else setPhase("exit"); }}
          className="t2-toast-close size-7"
          aria-label="关闭提示"
        >
          <X className="size-3" />
        </T2Button>
      </div>
    </div>
  );

  if (inline || typeof document === "undefined") return toast;
  return createPortal(toast, document.body);
}
