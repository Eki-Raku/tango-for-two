/**
 * Voice lint helper. Detects "GPT-flavored" copy patterns that violate the
 * D direction rules from docs/superpowers/design-system.md. Dev-only;
 * production builds compile this to a no-op via `import.meta.env.PROD`.
 *
 * Use `assertUserCopy(s)` at component boundaries (e.g. PageHero title).
 * Admin-area code passes `{ adminContext: true }` to opt out — admin copy
 * deliberately uses technical terms ("密钥 / 路由 / 渠道") that would
 * false-positive against generic prose detectors.
 */
export type VoiceLintEntry = {
  pattern: RegExp;
  reason: string;
};

export const FORBIDDEN_PATTERNS: VoiceLintEntry[] = [
  { pattern: /先看.*再决定/, reason: "instructional prose (rule 5: UI replaces prose hints)" },
  { pattern: /继续上次的/, reason: "verbose CTA (rule 4: cards are the entry)" },
  { pattern: /更像成品/, reason: "self-aware UI talk (rule 1: title is the function name)" },
  { pattern: /每个账号独立/, reason: "dev process leak (boundary: admin-only language in user surface)" },
  { pattern: /每日回声/, reason: "decorative hero (rule 1: one-word titles)" },
  { pattern: /把.*压回.*卡片/, reason: "marketing copy in product chrome (rule 1)" },
  { pattern: /^你们.*会留在这里$/, reason: "sentimental hero (rule 1)" },
  { pattern: /圆点越大.*记忆越深/, reason: "instructional prose (rule 5: use legend, not text)" },
  { pattern: /正在把.{0,30}(过来|带过来|准备好|接回来)/, reason: "decorative hero loading (rule 5: use skeleton, not prose)" },
  { pattern: /不再(提供|展开|铺)/, reason: "dev process leak (boundary: '不再 X' implies prior version)" },
];


/** A hit returned by findVoiceLintHits — same shape as a catalog entry. */
export type VoiceLintHit = VoiceLintEntry;

/**
 * Pure: returns all forbidden-pattern hits in s. Test this directly.
 */
export function findVoiceLintHits(s: string): VoiceLintHit[] {
  if (typeof s !== "string" || !s.trim()) return [];
  return FORBIDDEN_PATTERNS.filter((p) => p.pattern.test(s));
}

const _warnedCopy = new Set<string>();

/**
 * Side-effecting wrapper: emits console.warn in dev when copy is suspect.
 * No-op in production. Components use this at runtime against props.
 */
export function assertUserCopy(s: string, opts?: { adminContext?: boolean }): void {
  if (typeof import.meta !== "undefined" && import.meta.env?.PROD) return;
  if (opts?.adminContext) return;
  if (_warnedCopy.has(s)) return;
  const hits = findVoiceLintHits(s);
  if (hits.length === 0) return;
  _warnedCopy.add(s);
  for (const hit of hits) {
    console.warn(`[voice-lint] copy looks AI-generated: "${s}" — ${hit.reason}`);
  }
}
