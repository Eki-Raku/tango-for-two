import { ArrowRight, Plus, UsersRound, type LucideIcon } from "lucide-react";
import { SceneLink as Link } from "~/components/transition/SceneCut";
import { T2Button } from "~/components/ui/t2-button";
import { useAccess } from "~/features/access/AccessProvider";
import { cn } from "~/lib/utils";

type NoCompanionGuideProps = {
  /** Monospace registration code / stamp in the top-left corner */
  eyebrow?: string;
  /** Primary heading */
  title: string;
  /** Concise warm-paper editorial description */
  description: string;
  /** Optional custom icon */
  icon?: LucideIcon;
  /** Current page return path for Workshop state */
  returnTo?: string;
  /** Label for the primary /roles link (defaults to "选择角色") */
  selectLabel?: string;
  /** Label for the /workshop link (defaults to "创建角色") */
  createLabel?: string;
  className?: string;
};

/**
 * D1 Precision-Print Empty-Role Onboarding Guide (`NoCompanionGuide`).
 * Used when `roleId === 0` across `/memory`, `/diary`, `/schedule`, and `/capabilities`
 * so the user gets an immediate editorial onboarding card instead of a loading skeleton.
 */
export function NoCompanionGuide({
  eyebrow = "角色",
  title,
  description,
  icon: Icon = UsersRound,
  returnTo,
  selectLabel = "选择角色",
  createLabel = "创建角色",
  className,
}: NoCompanionGuideProps) {
  const access = useAccess();
  const canSelectRole = access.canVisit("/roles");
  const canCreateRole = access.can("workshop.generate") && access.canVisit("/workshop");

  return (
    <section
      data-no-companion-guide
      className={cn(
        "flex flex-1 flex-col items-center justify-center p-6",
        className,
      )}
    >
      <div className="relative w-full max-w-[440px] rounded-[var(--t2-radius-card,4px)] border border-[var(--t2-line)] bg-[var(--t2-panel)] p-6 text-left shadow-[var(--t2-shadow)]">
        {/* 顶部简洁中文状态条 */}
        <div className="mb-5 flex items-center justify-between border-b border-[var(--t2-line)] pb-3">
          <span className="text-xs font-medium tracking-[0.02em] text-[var(--t2-ink-3)]">
            {eyebrow}
          </span>
          <span
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--t2-border-accent)] bg-[var(--t2-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--t2-accent)]"
          >
            未选角色
          </span>
        </div>

        {/* Editorial emblem + copy */}
        <div className="flex items-start gap-4">
          <div
            className="grid size-11 shrink-0 place-items-center rounded-[var(--t2-radius-control,4px)] border border-[var(--t2-line-strong)] bg-[var(--t2-surface-soft)] text-[var(--t2-ink-2)]"
            aria-hidden="true"
          >
            <Icon className="size-5" strokeWidth={1.5} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--t2-ink)]">
              {title}
            </h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--t2-ink-2)]">
              {description}
            </p>
          </div>
        </div>

        {/* Actions footer */}
        {(canSelectRole || canCreateRole) ? (
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--t2-line)] pt-4">
            {canSelectRole ? (
              <T2Button asChild variant="outline" size="sm">
                <Link to="/roles">
                  {selectLabel}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </T2Button>
            ) : null}
            {canCreateRole ? (
              <T2Button asChild variant="game" size="sm">
                <Link to="/workshop" state={returnTo ? { returnTo } : undefined}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  {createLabel}
                </Link>
              </T2Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
