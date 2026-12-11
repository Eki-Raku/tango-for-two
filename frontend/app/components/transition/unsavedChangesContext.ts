import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";

export const UNSAVED_CHANGES_COPY = {
  title: "放弃未保存的修改？",
  description: "离开后，本次未保存的修改将会丢失。",
  confirmLabel: "放弃修改",
  cancelLabel: "继续编辑",
} as const;

export type UnsavedConfirmOptions = {
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
};

export type UnsavedScopeConfig = UnsavedConfirmOptions & {
  active: boolean;
  saving?: boolean;
  blockOnSamePath?: boolean;
  canProceed?: () => boolean;
  onDiscard?: () => void;
};

export type UnsavedScopeEntry = UnsavedScopeConfig & {
  id: string;
  order: number;
};

export type UnsavedChangesContextValue = {
  registerScope: (id: string, config: UnsavedScopeConfig) => void;
  unregisterScope: (id: string) => void;
  confirmDiscard: (options?: UnsavedConfirmOptions) => Promise<boolean>;
};

export const UnsavedChangesContext = createContext<UnsavedChangesContextValue | null>(null);

/** Registers an active unsaved-changes scope with the global provider when mounted. */
export function useUnsavedChangesScope(config: boolean | UnsavedScopeConfig) {
  const context = useContext(UnsavedChangesContext);
  const id = useId();
  const normalized: UnsavedScopeConfig = typeof config === "boolean" ? { active: config } : config;
  const active = Boolean(normalized.active || normalized.saving);

  const latestRef = useRef(normalized);
  latestRef.current = normalized;
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    if (!context || !active) return;
    const entry: UnsavedScopeConfig = {
      active: latestRef.current.active,
      saving: latestRef.current.saving,
      blockOnSamePath: latestRef.current.blockOnSamePath,
      title: latestRef.current.title,
      description: latestRef.current.description,
      confirmLabel: latestRef.current.confirmLabel,
      cancelLabel: latestRef.current.cancelLabel,
      canProceed: () => latestRef.current.canProceed?.() ?? true,
      onDiscard: () => latestRef.current.onDiscard?.(),
    };
    context.registerScope(id, entry);
  }, [
    context,
    id,
    active,
    normalized.active,
    normalized.saving,
    normalized.blockOnSamePath,
    normalized.title,
    normalized.description,
    normalized.confirmLabel,
    normalized.cancelLabel,
  ]);

  useEffect(() => {
    if (!context || active) return;
    context.unregisterScope(id);
  }, [context, id, active]);

  useEffect(() => {
    return () => {
      contextRef.current?.unregisterScope(id);
    };
  }, [id]);
}

/** Exposes unified confirmation helpers for in-view actions that discard unsaved drafts. */
export function useUnsavedChanges() {
  const context = useContext(UnsavedChangesContext);
  const confirmDiscard = useCallback(async (options?: UnsavedConfirmOptions) => {
    if (!context) return true;
    return context.confirmDiscard(options);
  }, [context]);
  const guardAction = useCallback(async (dirty: boolean, action: () => void | Promise<void>, options?: UnsavedConfirmOptions) => {
    if (dirty && !(await confirmDiscard(options))) return false;
    await action();
    return true;
  }, [confirmDiscard]);
  return { confirmDiscard, guardAction, hasProvider: Boolean(context) };
}

/** Unified dirty-leave guard shared by dialogs and sheets. */
export function useUnsavedDialogGuard({
  open,
  dirty = false,
  busy = false,
  onClose,
  onCancel,
  onDiscard,
}: {
  open: boolean;
  dirty?: boolean;
  busy?: boolean;
  onClose: () => void;
  onCancel?: () => void;
  onDiscard?: () => void;
}) {
  useUnsavedChangesScope({
    active: open && Boolean(dirty),
    saving: open && Boolean(busy && dirty),
    onDiscard,
  });

  const [pendingAction, setPendingAction] = useState<"close" | "cancel" | null>(null);
  useEffect(() => {
    if (!open || !dirty) setPendingAction(null);
  }, [open, dirty]);

  const leave = useCallback((action: "close" | "cancel") => {
    onDiscard?.();
    (action === "cancel" && onCancel ? onCancel : onClose)();
  }, [onCancel, onClose, onDiscard]);

  const requestLeave = useCallback((action: "close" | "cancel" = "close") => {
    if (!open || busy) return;
    if (dirty) setPendingAction(action);
    else leave(action);
  }, [busy, dirty, leave, open]);

  const cancelLeave = useCallback(() => setPendingAction(null), []);
  const confirmLeave = useCallback(() => {
    const action = pendingAction ?? "close";
    setPendingAction(null);
    leave(action);
  }, [leave, pendingAction]);

  return { pendingAction, requestLeave, cancelLeave, confirmLeave };
}
