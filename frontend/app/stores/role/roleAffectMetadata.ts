// 角色编辑使用的事件类型、六维取值范围与显示文案。
export const EVENT_TYPES = [
  { key: "PRAISE", label: "被夸时", note: "被认可时，TA 会更放松还是更克制。" },
  { key: "AFFECTION", label: "被示好时", note: "当你主动靠近，TA 会不会更愿意回应。" },
  { key: "APOLOGY", label: "你道歉时", note: "关系想修复时，TA 接住你的速度有多快。" },
  { key: "REQUEST_HELP", label: "你求助时", note: "当你需要 TA，TA 会不会更愿意站出来。" },
  { key: "DISAGREEMENT", label: "有分歧时", note: "意见不一样的时候，TA 会更强硬还是更愿意沟通。" },
  { key: "CONFUSION", label: "你迷茫时", note: "看见你不确定的时候，TA 会不会更愿意带着你走。" },
  { key: "REJECTION", label: "被拒绝时", note: "被推开之后，TA 会先退后还是继续靠近。" },
  { key: "INSULT", label: "被冒犯时", note: "被刺痛之后，TA 的防备会升到什么程度。" },
  { key: "BOUNDARY_PUSH", label: "被试探时", note: "边界被碰到的时候，TA 会立刻收紧多少。" },
  { key: "THREAT", label: "有压力时", note: "气氛变紧的时候，TA 会怎样保护自己和你。" },
] as const;

export type EventType = (typeof EVENT_TYPES)[number]["key"];

export const BASE_DIMENSIONS = [
  { key: "valence", label: "心情", min: -1, max: 1, step: 0.01, hint: "整体更明亮，还是更偏克制和低落。" },
  { key: "arousal", label: "反应", min: 0, max: 1, step: 0.01, hint: "更安静稳一点，还是更有张力一点。" },
  { key: "control", label: "底气", min: 0, max: 1, step: 0.01, hint: "遇事时更从容，还是更容易乱掉。" },
  { key: "trust", label: "信任", min: 0, max: 1, step: 0.01, hint: "更容易相信人，还是更习惯先观察。" },
  { key: "distance", label: "亲近", min: 0, max: 1, step: 0.01, hint: "更愿意靠近你，还是更习惯留一点距离。" },
  { key: "boundary", label: "防备", min: 0, max: 1, step: 0.01, hint: "更柔软好接近，还是更会保护自己。" },
] as const;

export const DELTA_DIMENSIONS = [
  { key: "valence", label: "心情", min: -0.5, max: 0.5, step: 0.01, hint: "这一类情况会让 TA 更开心，还是更受挫。" },
  { key: "arousal", label: "反应", min: -0.5, max: 0.5, step: 0.01, hint: "这一类情况会让 TA 更平静，还是更容易被带动。" },
  { key: "control", label: "底气", min: -0.5, max: 0.5, step: 0.01, hint: "这一类情况会让 TA 更稳，还是更容易失衡。" },
  { key: "trust", label: "信任", min: -0.5, max: 0.5, step: 0.01, hint: "这一类情况会让 TA 更愿意相信，还是更谨慎。" },
  { key: "distance", label: "亲近", min: -0.5, max: 0.5, step: 0.01, hint: "这一类情况会让 TA 更靠近，还是更想拉开距离。" },
  { key: "boundary", label: "防备", min: -0.5, max: 0.5, step: 0.01, hint: "这一类情况会让 TA 更放松，还是更快竖起防线。" },
] as const;

