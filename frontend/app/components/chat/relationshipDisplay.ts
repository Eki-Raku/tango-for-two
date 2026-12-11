import type { EmotionValues } from "~/components/ui/emotion-radar";

/** 一条可扫读的关系感受：只给出体感描述，不暴露底层数值。 */
export type RelationshipFeeling = { key: string; label: string; text: string };

/** 按阈值从低到高选描述；值缺失或非法时返回 null，由调用方省略该行。 */
function pick(value: unknown, steps: readonly [number, string][], fallback: string): string | null {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return null;
  for (const [limit, text] of steps) if (n < limit) return text;
  return fallback;
}

/**
 * 把后端 AffectState 转成真人能感受到的描述（拟真原则：现实里看不到对方的"信任值"）。
 * 语义沿后端：valence −1→1 消极→积极；trust 0→1；distance 0 亲密→1 疏远（不反转）。
 */
export function describeRelationshipFeelings(state: Partial<EmotionValues>): RelationshipFeeling[] {
  const rows: [string, string, string | null][] = [
    ["valence", "心情", pick(state.valence, [[-0.5, "很低落"], [-0.15, "有点闷"], [0.15, "平静"], [0.5, "不错"]], "很好")],
    ["trust", "对你", pick(state.trust, [[0.25, "还在观察你"], [0.5, "开始愿意相信你"], [0.75, "信任你"]], "毫无保留地信任你")],
    ["distance", "相处", pick(state.distance, [[0.25, "很亲近"], [0.45, "自在"], [0.7, "还有点拘谨"]], "保持着距离")],
  ];
  return rows.flatMap(([key, label, text]) => text ? [{ key, label, text }] : []);
}

export const relationshipPreferencesPath = (roleId: number) => `/capabilities/${roleId}?panel=preferences`;
