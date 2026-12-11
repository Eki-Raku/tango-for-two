export type AppearanceReferenceItem = {
  url: string;
  mime_type?: string;
  page_url?: string;
  title?: string;
  source?: string;
  evidenceLabel?: "用户确认" | "已核验来源";
};

export function normalizeAppearanceReferences<T extends AppearanceReferenceItem>(
  references: readonly T[],
): T[] {
  const seen = new Set<string>();
  const normalized: T[] = [];

  for (const reference of references) {
    const url = String(reference.url || "").trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    normalized.push({ ...reference, url });
  }

  return normalized;
}

export function removeAppearanceReference<T extends AppearanceReferenceItem>(
  references: readonly T[],
  removedUrl: string,
): T[] {
  const target = String(removedUrl || "").trim();
  return normalizeAppearanceReferences(references).filter(
    (reference) => reference.url !== target,
  );
}

export function reconcilePinnedReference(
  pinnedUrl: string | null,
  references: readonly AppearanceReferenceItem[],
): string | null {
  const target = String(pinnedUrl || "").trim();
  if (!target) return null;
  return normalizeAppearanceReferences(references).some(
    (reference) => reference.url === target,
  )
    ? target
    : null;
}
