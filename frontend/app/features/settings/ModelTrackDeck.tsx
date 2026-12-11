import { AnimatePresence, motion, useIsPresent } from "framer-motion";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { T2Help } from "~/components/ui/t2-help";

function useMediaReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(media.matches);
    sync();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", sync);
      return () => media.removeEventListener("change", sync);
    }
    media.addListener(sync);
    return () => media.removeListener(sync);
  }, []);
  return reduced;
}

export type ModelTrackChildItem = {
  id: string;
  label: string;
  modelText: string;
  rateText?: string | null;
  feeTooltip?: ReactNode;
  feeLabel?: string;
  sourceText?: string;
  overridden?: boolean;
  flagText?: string | null;
  ariaLabel?: string;
  disabled?: boolean;
  onEdit?: () => void;
  extra?: ReactNode;
  modelId?: string;
  rateId?: string;
  parentAttr?: string;
};

export type ModelTrackDeckProps = {
  as?: "div" | "li";
  compact?: boolean;
  label: string;
  displayModel?: string;
  statusLabel?: string;
  rateText?: string | null;
  feeTooltip?: ReactNode;
  feeLabel?: string;
  sourceText?: string;
  badgeText?: string | null;
  customized?: boolean;
  customizedCount?: number;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  toggleAriaLabel?: string;
  editAriaLabel?: string;
  ariaDescribedBy?: string;
  disabled?: boolean;
  readOnly?: boolean;
  onEdit?: () => void;
  headerExtra?: ReactNode;
  modelId?: string;
  rateId?: string;
  bayCaption?: string;
  children?: readonly ModelTrackChildItem[];
};

function TrackBranchStem({ isLast, overridden }: { isLast: boolean; overridden?: boolean }) {
  return (
    <span className="model-track-stem" data-overridden={overridden ? "true" : undefined} aria-hidden="true">
      <svg width="16" height="28" viewBox="0 0 16 28" fill="none">
        <path
          d={isLast ? "M6 0V14H15" : "M6 0V28M6 14H15"}
          stroke="currentColor"
          strokeWidth="1.25"
        />
      </svg>
      <span className="model-track-node" data-active={overridden ? "true" : undefined} />
    </span>
  );
}

function TrackBayClip({
  bayId,
  label,
  bayCaption,
  children,
  reducedMotion,
}: {
  bayId: string;
  label: string;
  bayCaption?: string;
  children: readonly ModelTrackChildItem[];
  reducedMotion: boolean;
}) {
  const isPresent = useIsPresent();
  const clipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = clipRef.current;
    if (!node) return;
    node.inert = !isPresent;
  }, [isPresent]);

  return (
    <motion.div
      ref={clipRef}
      key="bay"
      className="model-track-bay-clip"
      initial={reducedMotion ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={reducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : {
              height: { type: "spring", stiffness: 360, damping: 32, mass: 0.85 },
              opacity: { duration: 0.18, ease: "easeOut" },
            }
      }
    >
      <div id={bayId} className="model-track-bay" role="group" aria-label={`${label}子用途`}>
        {bayCaption ? <div className="model-track-bay-caption">{bayCaption}</div> : null}
        <div className="model-track-children">
          {children.map((child, index) => {
            const isLast = index === children.length - 1;
            const rowContent = (
              <>
                <TrackBranchStem isLast={isLast} overridden={child.overridden} />
                <span className="model-track-child-label-group">
                  <strong>{child.label}</strong>
                  {child.flagText ? (
                    <span className="model-track-child-flag">{child.flagText}</span>
                  ) : null}
                </span>
                <span id={child.modelId} className="model-track-child-model" title={child.modelText}>
                  {child.modelText}
                </span>
                {child.onEdit && child.feeTooltip ? (
                  <span className="model-track-fee-spacer" aria-hidden="true" />
                ) : null}
                {child.onEdit ? <ChevronRight className="model-track-edit-arrow" aria-hidden="true" /> : null}
              </>
            );

            return (
              <div
                key={child.id}
                className="model-track-child-row"
                data-overridden={child.overridden ? "true" : undefined}
                data-editable={child.onEdit ? "true" : undefined}
              >
                {child.onEdit ? (
                  <button
                    type="button"
                    className="model-track-child-btn"
                    data-parent={child.parentAttr}
                    aria-label={child.ariaLabel || `配置${child.label}`}
                    aria-describedby={child.modelId}
                    disabled={child.disabled || !isPresent}
                    onClick={child.onEdit}
                  >
                    {rowContent}
                  </button>
                ) : (
                  <div className="model-track-child-static" data-parent={child.parentAttr}>
                    {rowContent}
                  </div>
                )}
                {child.feeTooltip ? (
                  <div className="model-track-fee-help">
                    <T2Help label={child.feeLabel || `查看${child.label}模型费用`}>
                      {child.feeTooltip}
                    </T2Help>
                  </div>
                ) : null}
                {child.extra ? <div className="model-track-extra">{child.extra}</div> : null}
              </div>
            );
          })}
        </div>
      </div>
    </motion.div>
  );
}

export function ModelTrackDeck({
  as = "div",
  compact = false,
  label,
  displayModel = "",
  statusLabel,
  feeTooltip,
  feeLabel,
  badgeText,
  customized = false,
  expanded = false,
  onToggleExpanded,
  toggleAriaLabel,
  editAriaLabel,
  ariaDescribedBy,
  disabled = false,
  readOnly = false,
  onEdit,
  headerExtra,
  modelId,
  bayCaption,
  children = [],
}: ModelTrackDeckProps) {
  const reducedMotion = useMediaReducedMotion();
  const autoId = useId();
  const bayId = `${autoId}-bay`;
  const resolvedModelId = modelId ?? `${autoId}-model`;
  const statusId = `${autoId}-status`;
  const hasChildren = children.length > 0;
  const Container = as;
  const isParentStatusRow = hasChildren && Boolean(statusLabel);

  const mainContent = isParentStatusRow ? (
    <span className="model-track-row">
      <strong>{label}</strong>
      <span id={statusId} className="model-track-status-pill" data-customized={customized ? "true" : undefined}>
        {statusLabel}
      </span>
      {onEdit ? <ChevronRight className="model-track-edit-arrow" aria-hidden="true" /> : null}
    </span>
  ) : (
    <span className="model-track-row">
      <span className="model-track-label-group">
        <strong>{label}</strong>
        {readOnly ? <span className="model-track-readonly-pill">只读</span> : null}
        {badgeText ? <span className="model-track-badge">{badgeText}</span> : null}
      </span>
      <span id={resolvedModelId} className="model-track-single-model" title={displayModel}>
        {displayModel}
      </span>
      {onEdit && feeTooltip ? <span className="model-track-fee-spacer" aria-hidden="true" /> : null}
      {onEdit ? <ChevronRight className="model-track-edit-arrow" aria-hidden="true" /> : null}
    </span>
  );

  return (
    <Container
      className="model-track-deck"
      data-compact={compact ? "true" : undefined}
      data-customized={customized ? "true" : undefined}
      data-expanded={hasChildren && expanded ? "true" : undefined}
      data-has-children={hasChildren ? "true" : undefined}
      data-readonly={readOnly ? "true" : undefined}
    >
      <div className="model-track-header" data-editable={onEdit ? "true" : undefined}>
        {hasChildren && onToggleExpanded && onEdit ? (
          <button
            type="button"
            className="model-track-toggle"
            aria-expanded={expanded}
            aria-controls={bayId}
            aria-label={toggleAriaLabel || `${expanded ? "收起" : "展开"}${label}子用途`}
            onClick={onToggleExpanded}
          >
            <ChevronRight className="model-track-chevron" aria-hidden="true" />
            <span className="model-track-ticks" aria-hidden="true">
              {children.map((child) => (
                <i key={child.id} data-active={child.overridden ? "true" : undefined} />
              ))}
            </span>
          </button>
        ) : null}

        <div className="model-track-main-slot" data-editable={onEdit ? "true" : undefined}>
          {onEdit ? (
            <button
              type="button"
              className="model-track-main model-track-main-btn"
              aria-label={editAriaLabel || `配置${label}`}
              aria-describedby={ariaDescribedBy ?? (isParentStatusRow ? statusId : resolvedModelId)}
              disabled={disabled}
              onClick={onEdit}
            >
              {mainContent}
            </button>
          ) : hasChildren && onToggleExpanded ? (
            <button
              type="button"
              className="model-track-header-toggle"
              aria-expanded={expanded}
              aria-controls={bayId}
              aria-label={toggleAriaLabel || `${expanded ? "收起" : "展开"}${label}子用途`}
              aria-describedby={ariaDescribedBy ?? resolvedModelId}
              onClick={onToggleExpanded}
            >
              <span className="model-track-toggle model-track-toggle-passive" aria-hidden="true">
                <ChevronRight className="model-track-chevron" />
                <span className="model-track-ticks">
                  {children.map((child) => (
                    <i key={child.id} data-active={child.overridden ? "true" : undefined} />
                  ))}
                </span>
              </span>
              <span className="model-track-main">{mainContent}</span>
            </button>
          ) : (
            <div className="model-track-main model-track-main-static">
              {mainContent}
            </div>
          )}

          {feeTooltip ? (
            <div className="model-track-fee-help">
              <T2Help label={feeLabel || `查看${label}模型费用`}>
                {feeTooltip}
              </T2Help>
            </div>
          ) : null}
          {headerExtra ? <div className="model-track-extra">{headerExtra}</div> : null}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {hasChildren && expanded ? (
          <TrackBayClip
            bayId={bayId}
            label={label}
            bayCaption={bayCaption}
            children={children}
            reducedMotion={reducedMotion}
          />
        ) : null}
      </AnimatePresence>
    </Container>
  );
}
