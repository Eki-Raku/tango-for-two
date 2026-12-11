import type { BasePoint, RelationshipHealth, RelationshipPolicy, RelationshipStageExplanation, RelationshipSummary, RoleFieldSummaries } from "~/lib/api";
import { BASE_DIMENSIONS } from "~/stores";

export type TextFieldKey = "role_background" | "speech_pattern" | "world_setting" | "extra_rules";

export const ROLE_TEXT_LIMITS: Record<TextFieldKey, number> = {
  role_background: 4000,
  speech_pattern: 3000,
  world_setting: 4000,
  extra_rules: 2500,
};

export type CropPhase = "portrait" | "avatar";
export type RoleImageCropState = {
  imageSrc: string;
  fileName: string;
  phase: CropPhase;
  portraitFile: File | null;
  originalFile?: File;
  mediaRevision?: number;
  originalAssetId?: string | null;
  operationId?: string;
  roleId?: number;
  isCurrent?: () => boolean;
};
export type RelationshipViewState = {
  key: string;
  policy: RelationshipPolicy;
  summary: RelationshipSummary;
  explanation: RelationshipStageExplanation | null;
  health: RelationshipHealth;
  allowIntimateRelationship: boolean;
  intimacySettingLocked: boolean;
  intimacyBoundary?: { lineageId: string; boundaryVersion: number };
};

export const TEXT_FIELDS: Array<{
  key: TextFieldKey;
  summaryKey: keyof RoleFieldSummaries;
  label: string;
  placeholder: string;
}> = [
  { key: "role_background", summaryKey: "background", label: "角色背景", placeholder: "TA 过去经历过什么，现在最在意什么" },
  { key: "speech_pattern", summaryKey: "speech_pattern", label: "说话方式", placeholder: "说话习惯、语气和常用表达" },
  { key: "world_setting", summaryKey: "world_setting", label: "世界设定", placeholder: "TA 所在的世界、时代或生活环境" },
  { key: "extra_rules", summaryKey: "extra_rules", label: "额外规则", placeholder: "一定要守住的原则，或绝不能碰的地方" },
];

export const SUMMARY_FALLBACK_MAX = 120;

export function deriveSummary(text: string): string {
  const t = (text ?? "").trim();
  return t.length <= SUMMARY_FALLBACK_MAX ? t : t.slice(0, SUMMARY_FALLBACK_MAX);
}

export const FALLBACK_BASE_POINT = BASE_DIMENSIONS.reduce(
  (acc, dimension) => ({ ...acc, [dimension.key]: 0.5 }),
  {} as BasePoint
);

export const normalizePoint = (raw: Partial<Record<keyof BasePoint, unknown>> | undefined, fallback: BasePoint): BasePoint => ({
  valence: Number(raw?.valence ?? fallback.valence),
  arousal: Number(raw?.arousal ?? fallback.arousal),
  control: Number(raw?.control ?? fallback.control),
  trust: Number(raw?.trust ?? fallback.trust),
  distance: Number(raw?.distance ?? fallback.distance),
  boundary: Number(raw?.boundary ?? fallback.boundary),
});

export const diffPoint = (current: BasePoint, base: BasePoint): BasePoint => ({
  valence: current.valence - base.valence,
  arousal: current.arousal - base.arousal,
  control: current.control - base.control,
  trust: current.trust - base.trust,
  distance: current.distance - base.distance,
  boundary: current.boundary - base.boundary,
});

export const formatSigned = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}`;

export const getUpdatedAtTimestamp = (value?: string) => {
  if (!value) return 0;
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
};

export const getAllowIntimateRelationship = (policy: RelationshipPolicy | null) => {
  if (!policy) return false;
  return policy.allow_intimate_relationship === true;
};
