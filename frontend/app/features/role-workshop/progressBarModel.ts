import { PROGRESS_STEPS } from "./constants";

export type DotState = "done" | "current" | "pending";

export type ProgressDot = {
  stage: 1 | 2 | 3;
  label: string;
  state: DotState;
  clickable: boolean;
};

export function describeProgressBar(
  currentStage: 1 | 2 | 3,
): ProgressDot[] {
  return PROGRESS_STEPS.map((step) => {
    let state: DotState;
    if (step.stage < currentStage) {
      state = "done";
    } else if (step.stage === currentStage) {
      state = "current";
    } else {
      state = "pending";
    }
    return {
      stage: step.stage,
      label: step.label,
      state,
      clickable: step.stage <= currentStage,
    };
  });
}
