import { findVoiceLintHits } from "../../lib/voice-lint";

/**
 * Max page-header title length, in characters (code points; CJK counts 1 each).
 * Spec § 5.1: "一词标题，最多 4 字".
 */
export const MAX_TITLE_LENGTH = 4;

export type PageHeaderValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

export type PageHeaderValidationInput = {
  title: string;
};

/**
 * Pure validator for PageHeader props. Enforces D direction rule 1 at the
 * type/runtime boundary. Tested directly by node:test; the React component
 * calls this in dev mode and console.warns on failure.
 *
 * Length is measured in code points (Array.from / [...s]) so CJK characters
 * count as 1 each — "用户设置" is 4, not 12.
 */
export function validatePageHeaderProps(
  input: PageHeaderValidationInput,
): PageHeaderValidationResult {
  const title = input.title?.trim();

  if (!title) {
    return { ok: false, reason: "PageHeader.title cannot be empty" };
  }

  const length = [...title].length;
  if (length > MAX_TITLE_LENGTH) {
    return {
      ok: false,
      reason: `PageHeader.title 超过 ${MAX_TITLE_LENGTH} 字 (got ${length}): "${title}"`,
    };
  }

  const lintHits = findVoiceLintHits(title);
  if (lintHits.length > 0) {
    return {
      ok: false,
      reason: `PageHeader.title voice-lint hit: ${lintHits.map((h) => h.reason).join(", ")}`,
    };
  }

  return { ok: true };
}
