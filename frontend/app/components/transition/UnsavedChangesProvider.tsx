import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBeforeUnload, useBlocker, useLocation } from "react-router";
import { useSceneCutBlocker } from "~/components/transition/SceneCut";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import {
  UNSAVED_CHANGES_COPY,
  UnsavedChangesContext,
  type UnsavedConfirmOptions,
  type UnsavedScopeConfig,
  type UnsavedScopeEntry,
} from "./unsavedChangesContext";

export { UNSAVED_CHANGES_COPY, useUnsavedChanges, useUnsavedChangesScope, useUnsavedDialogGuard } from "./unsavedChangesContext";
export type { UnsavedConfirmOptions, UnsavedScopeConfig } from "./unsavedChangesContext";

type PendingConfirm = {
  options?: UnsavedConfirmOptions;
  resolve: (confirmed: boolean) => void;
};

/** 全局未保存更改统一托管层：接管页面离开拦截、标签卸载提示及页内放弃确认弹窗。 */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const [scopes, setScopes] = useState<UnsavedScopeEntry[]>([]);
  const orderRef = useRef(0);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const pendingConfirmRef = useRef<PendingConfirm | null>(null);
  pendingConfirmRef.current = pendingConfirm;

  const registerScope = useCallback((id: string, config: UnsavedScopeConfig) => {
    setScopes(current => {
      const existing = current.find(entry => entry.id === id);
      const entry: UnsavedScopeEntry = { ...config, id, order: existing ? existing.order : ++orderRef.current };
      if (!existing) return [...current, entry];
      return current.map(item => (item.id === id ? entry : item));
    });
  }, []);

  const unregisterScope = useCallback((id: string) => {
    setScopes(current => (current.some(entry => entry.id === id) ? current.filter(entry => entry.id !== id) : current));
  }, []);

  const confirmDiscard = useCallback((options?: UnsavedConfirmOptions) => {
    pendingConfirmRef.current?.resolve(false);
    return new Promise<boolean>(resolve => {
      setPendingConfirm({ options, resolve });
    });
  }, []);

  useEffect(() => () => { pendingConfirmRef.current?.resolve(false); }, []);

  const contextValue = useMemo(() => ({ registerScope, unregisterScope, confirmDiscard }), [registerScope, unregisterScope, confirmDiscard]);

  const hasAnyPending = scopes.some(scope => scope.active || scope.saving);
  useBeforeUnload(useCallback(event => {
    if (!hasAnyPending) return;
    event.preventDefault();
    event.returnValue = "";
  }, [hasAnyPending]));

  const scopesRef = useRef(scopes);
  scopesRef.current = scopes;

  const location = useLocation();
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const active = scopesRef.current;
    return active.some(scope => {
      if (!scope.active && !scope.saving) return false;
      return scope.blockOnSamePath
        ? currentLocation.key !== nextLocation.key
        : currentLocation.pathname !== nextLocation.pathname;
    });
  });
  useSceneCutBlocker(blocker.state);

  const blockingScopes = useMemo(() => {
    if (blocker.state !== "blocked") return [];
    const nextLocation = blocker.location;
    return scopes.filter(scope => {
      if (!scope.active && !scope.saving) return false;
      return scope.blockOnSamePath
        ? location.key !== nextLocation.key
        : location.pathname !== nextLocation.pathname;
    });
  }, [blocker, location.key, location.pathname, scopes]);

  const primaryBlockerScope = useMemo(() => {
    const savingScope = [...blockingScopes].reverse().find(scope => scope.saving);
    if (savingScope) return savingScope;
    return blockingScopes[blockingScopes.length - 1] ?? null;
  }, [blockingScopes]);

  const blockerSaving = blockingScopes.some(scope => scope.saving);

  const confirmBlockerLeave = () => {
    if (blocker.state !== "blocked") return;
    if (blockingScopes.some(scope => scope.canProceed && !scope.canProceed())) {
      blocker.reset();
      return;
    }
    blockingScopes.forEach(scope => scope.onDiscard?.());
    blocker.proceed();
  };

  const resolveImperative = (confirmed: boolean) => {
    const current = pendingConfirmRef.current;
    pendingConfirmRef.current = null;
    setPendingConfirm(null);
    current?.resolve(confirmed);
  };

  return (
    <UnsavedChangesContext.Provider value={contextValue}>
      {children}
      <ThemedDialog
        open={blocker.state === "blocked"}
        title={primaryBlockerScope?.title ?? (blockerSaving ? "正在保存修改" : UNSAVED_CHANGES_COPY.title)}
        description={primaryBlockerScope?.description ?? (blockerSaving ? "请等待保存完成。" : UNSAVED_CHANGES_COPY.description)}
        confirmLabel={primaryBlockerScope?.confirmLabel ?? UNSAVED_CHANGES_COPY.confirmLabel}
        cancelLabel={primaryBlockerScope?.cancelLabel ?? UNSAVED_CHANGES_COPY.cancelLabel}
        confirmDisabled={blockerSaving}
        onClose={() => { if (blocker.state === "blocked") blocker.reset(); }}
        onConfirm={confirmBlockerLeave}
      />
      <ThemedDialog
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.options?.title ?? UNSAVED_CHANGES_COPY.title}
        description={pendingConfirm?.options?.description ?? UNSAVED_CHANGES_COPY.description}
        confirmLabel={pendingConfirm?.options?.confirmLabel ?? UNSAVED_CHANGES_COPY.confirmLabel}
        cancelLabel={pendingConfirm?.options?.cancelLabel ?? UNSAVED_CHANGES_COPY.cancelLabel}
        onClose={() => resolveImperative(false)}
        onConfirm={() => resolveImperative(true)}
      />
    </UnsavedChangesContext.Provider>
  );
}
