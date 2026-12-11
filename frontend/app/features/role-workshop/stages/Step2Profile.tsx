import { useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import AppearanceReferencePack from "~/components/role/AppearanceReferencePack";
import WorkshopIcon from "../components/WorkshopIcon";
import { FIELD_LABELS, STEP2_HEADING } from "../constants";
import type { CursorAction, FieldState } from "../cursorReducer";
import { isProfileComplete } from "../cursorReducer";
import { FIELD_ORDER, type FieldKey, type FieldOutcome, type VisualReference, type WorkshopWarning } from "../types";
import Step2FieldCard from "./Step2FieldCard";

type Props = {
  state: FieldState;
  outcomes: Record<FieldKey, FieldOutcome>;
  warnings?: WorkshopWarning[];
  dispatch: (a: CursorAction) => void;
  onAdvance: () => void;
  onSkipMemories: () => void;
  reuseMemories?: boolean;
  hasMemoryDraft?: boolean;
  referenceImages: VisualReference[];
  onRegenerateField: (field: FieldKey) => void;
  onUploadReference: (file: File) => Promise<VisualReference>;
  onDeleteReference: (url: string) => void;
  busy: boolean;
  backendPath?: string;
};

export default function Step2Profile({
  state, outcomes, dispatch, onAdvance, onSkipMemories, referenceImages, onRegenerateField,
  onUploadReference, onDeleteReference, busy, backendPath, reuseMemories, hasMemoryDraft, warnings = [],
}: Props) {
  const [activeIndex, setActiveIndex] = useState(0);
  const safeIndex = Math.max(0, Math.min(FIELD_ORDER.length - 1, activeIndex));
  const activeField = FIELD_ORDER[safeIndex];
  const prevField = safeIndex > 0 ? FIELD_ORDER[safeIndex - 1] : null;
  const nextField = safeIndex < FIELD_ORDER.length - 1 ? FIELD_ORDER[safeIndex + 1] : null;
  const complete = isProfileComplete(state);
  // Missing fields already carry their own status; old drafts may still include internal warnings.
  const profileWarnings = warnings.filter(
    (warning) =>
      warning.code !== "WS-3005" &&
      warning.code !== "WS_NO_SEARCH_SOURCES" &&
      !FIELD_ORDER.includes(warning.shard as FieldKey),
  );
  return (
    <section className="workshop-step2">
      <div className="workshop-step2-list">
        <header>
          <h2 className="sr-only">{STEP2_HEADING}</h2>
        </header>
        {profileWarnings.length > 0 ? <aside role="note" aria-label="角色资料提示"
          className="rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-surface-soft)] px-3 py-2 text-sm leading-6 text-[var(--t2-ink-2)]">
          <ul className="list-disc pl-4">{profileWarnings.map((warning, index) => <li key={index} className="break-words">{warning.message}</li>)}</ul>
        </aside> : null}
        <div className="workshop-profile-grid">
          <Step2FieldCard
            key={activeField}
            field={activeField}
            stepBadge={`0${safeIndex + 1} / 0${FIELD_ORDER.length}`}
            value={state.selections[activeField].value}
            outcome={outcomes[activeField]}
            warnings={warnings.filter((warning) => warning.shard === activeField)}
            busy={busy}
            onChange={(value) => dispatch({ type: "MANUAL_EDIT", field: activeField, value })}
            onRegenerate={() => onRegenerateField(activeField)}
          />
        </div>
        <nav className="workshop-step2-pager" aria-label="设定翻页">
          <T2Button
            type="button"
            variant="ghost"
            disabled={!prevField}
            onClick={() => setActiveIndex((value) => Math.max(0, value - 1))}
          >
            <WorkshopIcon name="chevron-right" className="rotate-180 shrink-0" size={14} />
            <span className="workshop-step2-pager-label">{prevField ? FIELD_LABELS[prevField].title : "第一页"}</span>
          </T2Button>
          <span className="workshop-step2-pager-meta" aria-hidden="true">
            {safeIndex + 1} / {FIELD_ORDER.length}
          </span>
          <T2Button
            type="button"
            variant="ghost"
            disabled={!nextField}
            onClick={() => setActiveIndex((value) => Math.min(FIELD_ORDER.length - 1, value + 1))}
          >
            <span className="workshop-step2-pager-label">{nextField ? FIELD_LABELS[nextField].title : "已是末页"}</span>
            <WorkshopIcon name="chevron-right" className="shrink-0" size={14} />
          </T2Button>
        </nav>
        <div data-guide="role-reference" className="workshop-reference-section">
          <h3 className="text-base font-semibold">参考图（选填）</h3>
          <AppearanceReferencePack
            references={referenceImages}
            busy={busy}
            backendPath={backendPath}
            maxReferences={3}
            onUploadReference={onUploadReference}
            onDeleteReference={onDeleteReference}
          />
        </div>
        <div data-guide="role-memory-choice" className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <T2Button variant="ghost" disabled={!complete || busy} onClick={onSkipMemories}>
            {hasMemoryDraft ? "沿用已有记忆草稿" : "不添加初始记忆"}
          </T2Button>
          <T2Button disabled={!complete || busy} onClick={onAdvance}>
            {reuseMemories ? "继续选择记忆" : "生成初始记忆"}<WorkshopIcon name="chevron-right" size={16} />
          </T2Button>
        </div>
      </div>
    </section>
  );
}
