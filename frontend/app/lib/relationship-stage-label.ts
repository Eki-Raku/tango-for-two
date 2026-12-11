const STAGE_LABELS: Record<string, string> = {
  stranger: "陌生", acquaintance: "相识", familiar: "熟悉",
  trusted: "信任", close: "亲近", bonded: "羁绊",
};

export function relationshipStageLabel(stage: string | null | undefined): string {
  if (!stage) return "尚未记录";
  return STAGE_LABELS[stage] || stage;
}
