import { X } from "lucide-react";
import { useRef, type ReactNode, type RefObject } from "react";
import { UNSAVED_CHANGES_COPY, useUnsavedDialogGuard } from "~/components/transition/unsavedChangesContext";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "./dialog";
import { T2Button } from "./t2-button";

// A newly opened inner dialog can receive focus before Radix transfers its
// document-level Escape listener. Route just that event to the focused dialog.
const nestedEscapeEvents = new WeakSet<KeyboardEvent>();

type ThemedDialogProps = {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string | null;
  icon?: ReactNode;
  children?: ReactNode | ((requestCancel: () => void) => ReactNode);
  size?: "default" | "wide";
  scrollBody?: boolean;
  busy?: boolean;
  dirty?: boolean;
  confirmDisabled?: boolean;
  destructiveConfirm?: boolean;
  secondaryAction?: ReactNode;
  returnFocusRef?: RefObject<HTMLElement | null>;
  confirmButtonRef?: RefObject<HTMLButtonElement | null>;
  discardTitle?: string;
  discardDescription?: string;
  discardConfirmLabel?: string;
  discardCancelLabel?: string;
  onConfirm: () => void;
  onClose: () => void;
  onCancel?: () => void;
  onDiscard?: () => void;
};

export function ThemedDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "取消",
  icon,
  children,
  size = "default",
  scrollBody = false,
  busy = false,
  dirty = false,
  confirmDisabled = false,
  destructiveConfirm = false,
  secondaryAction,
  returnFocusRef,
  confirmButtonRef,
  discardTitle,
  discardDescription,
  discardConfirmLabel,
  discardCancelLabel,
  onConfirm,
  onClose,
  onCancel,
  onDiscard,
}: ThemedDialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const { pendingAction, requestLeave, cancelLeave, confirmLeave } = useUnsavedDialogGuard({
    open,
    dirty,
    busy,
    onClose,
    onCancel,
    onDiscard,
  });
  const requestCancel = () => requestLeave("cancel");
  const renderedChildren = typeof children === "function" ? children(requestCancel) : children;

  return <Dialog open={open} onOpenChange={next => { if (!next && !busy) requestLeave("close"); }}>
    <DialogContent presentation="themed" ref={panel} data-t2-themed-dialog="" showCloseButton={false}
      className={size === "wide" ? "theme-dialog-panel-wide" : scrollBody ? "theme-dialog-panel-scroll" : undefined}
      aria-busy={busy || undefined} {...(!description ? { "aria-describedby": undefined } : {})}
      onOpenAutoFocus={() => { previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
      onCloseAutoFocus={event => {
        event.preventDefault();
        const target = returnFocusRef?.current ?? previousFocus.current;
        if (target?.isConnected) target.focus();
      }}
      onEscapeKeyDown={event => {
        const owner = event.target instanceof Element ? event.target.closest("[role=dialog]") : null;
        if (owner?.hasAttribute("data-t2-themed-dialog") && owner !== panel.current) {
          nestedEscapeEvents.add(event);
          event.preventDefault();
        } else if (busy) event.preventDefault();
      }}
      onKeyDown={event => {
        if (!nestedEscapeEvents.has(event.nativeEvent)) return;
        if (!(event.target instanceof Element) || event.target.closest("[role=dialog]") !== event.currentTarget) return;
        nestedEscapeEvents.delete(event.nativeEvent);
        event.stopPropagation();
        if (!busy) requestLeave("close");
      }}
      onInteractOutside={event => { if (busy) event.preventDefault(); }}>
      <T2Button type="button" variant="ghost" size="icon" onClick={() => requestLeave("close")} disabled={busy}
        className="absolute right-2 top-2 size-11 text-muted-foreground hover:text-foreground" aria-label="关闭弹窗">
        <X className="size-4" aria-hidden="true" />
      </T2Button>
      {icon ? <div className="theme-dialog-icon">{icon}</div> : null}
      <DialogTitle asChild><h3 className="mt-3 pr-10 text-[1.35rem] font-semibold tracking-tight">{title}</h3></DialogTitle>
      {description ? <DialogDescription className="mt-3 text-sm leading-7 text-muted-foreground">{description}</DialogDescription> : null}
      {renderedChildren ? <div className={`theme-dialog-content mt-4${size === "wide" ? " theme-dialog-content-wide" : scrollBody ? " theme-dialog-content-scroll" : ""}`}>{renderedChildren}</div> : null}
      <div className="theme-dialog-actions mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {secondaryAction}
        {cancelLabel ? <T2Button type="button" variant="outline" onClick={requestCancel} disabled={busy}>{cancelLabel}</T2Button> : null}
        <T2Button ref={confirmButtonRef} type="button" variant={destructiveConfirm ? "destructive" : undefined} onClick={onConfirm} disabled={busy || confirmDisabled}>{confirmLabel}</T2Button>
      </div>
      {open && pendingAction ? (
        <ThemedDialog
          open
          dirty={false}
          title={discardTitle ?? UNSAVED_CHANGES_COPY.title}
          description={discardDescription ?? UNSAVED_CHANGES_COPY.description}
          confirmLabel={discardConfirmLabel ?? UNSAVED_CHANGES_COPY.confirmLabel}
          cancelLabel={discardCancelLabel ?? UNSAVED_CHANGES_COPY.cancelLabel}
          onClose={cancelLeave}
          onConfirm={confirmLeave}
        />
      ) : null}
    </DialogContent>
  </Dialog>;
}
