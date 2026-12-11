import { useId } from "react";
import { T2Button } from "~/components/ui/t2-button";

import { describeProgressBar } from "./progressBarModel";
import WorkshopIcon from "./components/WorkshopIcon";

type Props = {
  currentStage: 1 | 2 | 3;
  onDotClick?: (stage: 1 | 2 | 3) => void;
  onClose?: () => void;
  exitLabel?: string;
  navigationDisabled?: boolean;
};

export default function WorkshopProgressBar({ currentStage, onDotClick, onClose, exitLabel = "退出工坊", navigationDisabled = false }: Props) {
  const dots = describeProgressBar(currentStage);
  const completedDescription = useId();
  return (
    <div className="workshop-progressbar" role="navigation" aria-label="角色工坊进度">
      <span id={completedDescription} hidden>已完成</span>
      <ol className="workshop-progressbar-track">
        {dots.map((dot, idx) => (
          <li key={dot.stage} className="workshop-progressbar-step">
            {idx > 0 && (
              <span
                className={`workshop-progressbar-line workshop-progressbar-line-${
                  dots[idx - 1].state === "done" && dot.state !== "pending" ? "done" : "pending"
                }`}
                aria-hidden
              />
            )}
            <T2Button
              type="button"
              variant="ghost"
              size="lg"
              className={`t2-selection-tab workshop-progressbar-dot workshop-progressbar-dot-${dot.state} px-3 text-[13px] max-[639px]:h-16 max-[639px]:px-[3px] max-[639px]:text-xs`}
              onClick={() => dot.clickable && onDotClick?.(dot.stage)}
              disabled={navigationDisabled || !dot.clickable}
              aria-current={dot.state === "current" ? "step" : undefined}
              aria-describedby={dot.state === "done" ? completedDescription : undefined}
            >
              <span className="workshop-progressbar-marker" aria-hidden="true">
                <span className="workshop-progressbar-number">{dot.stage}</span>
                <span className="workshop-progressbar-check">
                  {dot.state === "done" && <WorkshopIcon name="check" size={12} />}
                </span>
              </span>
              <span className="workshop-progressbar-label">{dot.label}</span>
            </T2Button>

          </li>
        ))}
      </ol>
      {onClose && (
        <T2Button
          type="button"
          variant="ghost"
          size="icon"
          className="workshop-progressbar-close size-11"
          onClick={onClose}
          aria-label={exitLabel}
          title={exitLabel}
        >
          <WorkshopIcon name="x" size={16} />
        </T2Button>
      )}
    </div>
  );
}
