import type { MemoryCandidate } from "./types";

export type MemoryDraftState = {
  candidates: MemoryCandidate[];
  selectedIds: string[];
};

export function moveMemory(state: MemoryDraftState, id: string): MemoryDraftState {
  if (!state.candidates.some((candidate) => candidate.id === id)) return state;
  if (state.selectedIds.includes(id)) {
    return { ...state, selectedIds: state.selectedIds.filter((selectedId) => selectedId !== id) };
  }
  return { ...state, selectedIds: [...state.selectedIds, id] };
}

export function updateMemory(
  state: MemoryDraftState,
  id: string,
  patch: Pick<MemoryCandidate, "display_title" | "content">,
): MemoryDraftState {
  return {
    ...state,
    candidates: state.candidates.map((candidate) =>
      candidate.id === id ? { ...candidate, ...patch } : candidate,
    ),
  };
}

export function addManualMemory(
  state: MemoryDraftState,
  input: Pick<MemoryCandidate, "id" | "display_title" | "content">,
): MemoryDraftState {
  const candidate: MemoryCandidate = {
    ...input,
    kind: "memory",
    tags: [],
    confidence: 1,
  };
  return {
    candidates: [...state.candidates, candidate],
    selectedIds: [...state.selectedIds, candidate.id],
  };
}

export function deleteMemory(state: MemoryDraftState, id: string): MemoryDraftState {
  return {
    candidates: state.candidates.filter((candidate) => candidate.id !== id),
    selectedIds: state.selectedIds.filter((selectedId) => selectedId !== id),
  };
}
