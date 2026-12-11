/**
 * Pure model for StatRow. Lives separately from the React component so
 * the logic is unit-testable directly via `node:test` (which can't import
 * .tsx). The .js mirror beside this file is the artifact tests import;
 * keep them byte-aligned (same convention as voice-lint.{ts,js} and
 * features/role-workshop/hooks/immersionUtils.{ts,js}).
 */

export type StatItem = {
  value: string | number;
  label: string;
};

/**
 * Cap on how many stats render in a single row before truncation.
 * Spec § 5.1: "stats 为空数组时不渲染 StatRow （留白，符合规则 3）".
 */
export const MAX_VISIBLE_STATS = 4;

export function formatStatValue(v: string | number): string {
  if (typeof v === "number" && !Number.isFinite(v)) return "—";
  return String(v);
}

export function normalizeStatItems(items: StatItem[] | undefined): StatItem[] {
  if (!items || items.length === 0) return [];
  return items.slice(0, MAX_VISIBLE_STATS);
}
