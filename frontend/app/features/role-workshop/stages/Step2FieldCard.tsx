import { T2Label } from "~/components/ui/t2-label";
import { T2Button } from "~/components/ui/t2-button";
import { Textarea } from "~/components/ui/textarea";
import { FIELD_LABELS } from "../constants";
import type { FieldKey, FieldOutcome, WorkshopWarning } from "../types";
import WorkshopIcon from "../components/WorkshopIcon";
import { resolveWorkshopError } from "../errorMessages";

type Props = {
  field: FieldKey;
  stepBadge?: string;
  value: string;
  outcome: FieldOutcome;
  warnings?: WorkshopWarning[];
  busy: boolean;
  onChange: (value: string) => void;
  onRegenerate: () => void;
};

export default function Step2FieldCard({ field, stepBadge, value, outcome, busy, onChange, onRegenerate, warnings = [] }: Props) {
  const label = FIELD_LABELS[field];
  const failureReason = !value.trim() && outcome.state !== "succeeded"
    ? (outcome.reason_code ? resolveWorkshopError({ error_code: outcome.reason_code, error_message: outcome.reason_message }, true).message : "未生成")
    : "";
  const fieldWarnings = warnings.filter(warning => warning.code !== "WS-3005"
    && warning.code !== "WS_NO_SEARCH_SOURCES"
    && !(failureReason && (warning.code === outcome.reason_code || warning.message === outcome.reason_message || warning.message === failureReason)));
  const descriptionIds = [failureReason ? `workshop-${field}-error` : "", fieldWarnings.length ? `workshop-${field}-warnings` : ""].filter(Boolean).join(" ");
  return (
    <article className="workshop-field-card" data-field={field}>
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2 min-w-0">
          {stepBadge ? <span className="font-mono text-xs text-[var(--t2-ink-3)] shrink-0">{stepBadge}</span> : null}
          <h3 className="text-base font-semibold"><T2Label htmlFor={`workshop-${field}`}>{label.title}</T2Label></h3>
        </div>
        <T2Button type="button" variant="ghost" onClick={onRegenerate} disabled={busy} aria-label={`重新生成${label.title}`}>
          <WorkshopIcon name="refresh-cw" size={14} />重新生成
        </T2Button>
      </header>
      <Textarea
        id={`workshop-${field}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="workshop-profile-content min-h-64 max-h-[30rem] resize-y md:min-h-80"
        disabled={busy}
        placeholder={`填写${label.title}`}
        aria-describedby={descriptionIds || undefined}
      />
      {failureReason && <p id={`workshop-${field}-error`} role="status" className="text-sm text-destructive">{failureReason}</p>}
      {fieldWarnings.length > 0 ? <aside id={`workshop-${field}-warnings`} role="note" aria-label={`${label.title}资料提示`}
        className="rounded-[4px] border border-[var(--t2-line)] bg-[var(--t2-surface-soft)] px-3 py-2 text-sm leading-6 text-[var(--t2-ink-2)]">
        <ul className="list-disc pl-4">{fieldWarnings.map((warning, index) => <li key={index} className="break-words">{warning.message}</li>)}</ul>
      </aside> : null}
    </article>
  );
}
