import { FIELD_ORDER, type FieldKey, type FieldSelection } from "./types";

// Read-only summary box cap. Mirrors backend FIELD_SUMMARY_MAX (120) but we
// truncate to a shorter glance length for manually-edited content fallback.
const SUMMARY_FALLBACK_MAX = 120;

export type FieldState = {
  cursors: Record<FieldKey, number>;
  selections: Record<FieldKey, FieldSelection>;
};

export type CursorAction =
  | { type: "MANUAL_EDIT"; field: FieldKey; value: string };

export type CandidatesByField = Record<FieldKey, string[]>;
export type SummariesByField = Record<FieldKey, string[]>;

function summarize(text: string): string {
  const t = (text ?? "").trim();
  return t.length <= SUMMARY_FALLBACK_MAX ? t : t.slice(0, SUMMARY_FALLBACK_MAX);
}

function summaryAt(
  summaries: SummariesByField | undefined,
  field: FieldKey,
  index: number,
  fallbackValue: string,
): string {
  const s = summaries?.[field]?.[index];
  if (s && s.trim()) return s;
  return summarize(fallbackValue);
}

export function initialFieldState(
  candidates: CandidatesByField,
  summaries?: SummariesByField,
): FieldState {
  const cursors = {} as Record<FieldKey, number>;
  const selections = {} as Record<FieldKey, FieldSelection>;
  for (const k of FIELD_ORDER) {
    cursors[k] = 0;
    const list = candidates[k] ?? [];
    const value = list[0] ?? "";
    selections[k] = {
      value,
      summary: summaryAt(summaries, k, 0, value),
    };
  }
  return { cursors, selections };
}

export function applyAction(
  state: FieldState,
  candidates: CandidatesByField,
  action: CursorAction,
  summaries?: SummariesByField,
): FieldState {
  const next: FieldState = {
    cursors: { ...state.cursors },
    selections: { ...state.selections, [action.field]: { ...state.selections[action.field] } },
  };
  switch (action.type) {
    case "MANUAL_EDIT": {
      next.selections[action.field].value = action.value;
      // User rewrote the full content — the LLM summary no longer matches, so
      // derive the read-only box text from the edited content.
      next.selections[action.field].summary = summarize(action.value);
      return next;
    }
    default:
      return state;
  }
}

export function isProfileComplete(state: FieldState): boolean {
  return FIELD_ORDER.every((field) => state.selections[field].value.trim().length > 0);
}
