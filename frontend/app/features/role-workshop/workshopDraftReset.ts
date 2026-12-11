// 工坊草稿回退工厂（自 WorkshopShell.tsx 的重复字面量收敛而来）。
//
// 职责：提供"空 Step2 光标态"与"空 Step3 选项态"的唯一构造入口，替换
// 任务终态回写与返回上一步确认里反复手写的对象字面量；草稿结构新增字段
// 时只需改这里一处。
import { DEFAULT_ALLOW_INTIMATE_RELATIONSHIP } from "./relationshipTrackOptions";
import type { WorkshopDraft } from "./types";

/** 构造空的 Step2 光标与选择状态（全部字段回到第 0 项、无选中）。 */
export function emptyStep2State(): WorkshopDraft["step2"] {
  return {
    cursors: { background: 0, speech_pattern: 0, world_setting: 0, extra_rules: 0 },
    selections: {
      background: { value: "", summary: "" },
      speech_pattern: { value: "", summary: "" },
      world_setting: { value: "", summary: "" },
      extra_rules: { value: "", summary: "" },
    },
  };
}

/** 构造空的 Step3 选项状态（未选记忆、无标签、默认生成头像）。 */
export function emptyStep3State(): WorkshopDraft["step3"] {
  return {
    selectedMemoryIds: [],
    seedTags: [],
    generateAvatar: true,
    allowIntimateRelationship: DEFAULT_ALLOW_INTIMATE_RELATIONSHIP,
    selectedStickerUrls: [],
  };
}

/** 将草稿退回第 1 步并清空第 2、3 步生成内容。 */
export function resetDraftToStage1(draft: WorkshopDraft): WorkshopDraft {
  return {
    ...draft,
    referenceImages: [],
    step1Result: null,
    step2: emptyStep2State(),
    step3Result: null,
    step3: emptyStep3State(),
    stage: 1,
  };
}
