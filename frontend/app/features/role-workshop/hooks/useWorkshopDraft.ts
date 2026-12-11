import { useCallback, useEffect, useRef, useState } from "react";

import {
  clearDraft,
  createFreshDraft,
  loadDraft,
  saveDraft,
  type DraftStorage,
} from "../draftStore";
import type { WorkshopDraft } from "../types";

function safeStorage(): DraftStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export type UseWorkshopDraft = {
  draft: WorkshopDraft;
  setDraft: (next: WorkshopDraft) => boolean;
  persist: (next: WorkshopDraft) => boolean;
  hasPersistedDraft: boolean;
  storageAvailable: boolean;
  ready: boolean;
  resetDraft: () => void;
};

export function useWorkshopDraft(accountScopeKey: string): UseWorkshopDraft {
  const [draft, setDraftState] = useState<WorkshopDraft>(() => createFreshDraft());
  const [hasPersistedDraft, setHasPersistedDraft] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [ready, setReady] = useState(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    const currentStorage = safeStorage();
    const restored = currentStorage && loadDraft(currentStorage, accountScopeKey);
    setStorageAvailable(currentStorage !== null);
    setHasPersistedDraft(restored !== null);
    setDraftState(restored ?? createFreshDraft());
    setReady(true);
  }, [accountScopeKey]);

  const persist = useCallback((next: WorkshopDraft): boolean => {
    const currentStorage = safeStorage();
    const saved = currentStorage !== null && saveDraft(currentStorage, next, accountScopeKey);
    setStorageAvailable(saved);
    return saved;
  }, [accountScopeKey]);

  const setDraft = useCallback((next: WorkshopDraft): boolean => {
    if (!aliveRef.current) return false;
    const saved = persist(next);
    setDraftState(next);
    return saved;
  }, [persist]);

  const resetDraft = useCallback(() => {
    const currentStorage = safeStorage();
    if (currentStorage) clearDraft(currentStorage, accountScopeKey);
    setHasPersistedDraft(false);
    setDraftState(createFreshDraft());
  }, [accountScopeKey]);

  return { draft, setDraft, persist, hasPersistedDraft, storageAvailable, ready, resetDraft };
}
