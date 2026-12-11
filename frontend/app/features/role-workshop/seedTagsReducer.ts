import { MAX_SEED_TAGS, SEED_TAG_MAX_LEN } from "./constants";

export type AddOutcome =
  | "OK"
  | "EMPTY"
  | "TOO_LONG"
  | "DUPLICATE"
  | "OVER_LIMIT";

export type AddResult = {
  tags: string[];
  invalid?: AddOutcome;
  flashIndex: number | null;
};

export function addTag(tags: string[], raw: string): AddResult {
  if (tags.length >= MAX_SEED_TAGS) return { tags, invalid: "OVER_LIMIT", flashIndex: null };
  const v = raw.trim();
  if (!v) return { tags, invalid: "EMPTY", flashIndex: null };
  if (v.length > SEED_TAG_MAX_LEN) return { tags, invalid: "TOO_LONG", flashIndex: null };
  const dup = tags.indexOf(v);
  if (dup !== -1) return { tags, invalid: "DUPLICATE", flashIndex: dup };
  return { tags: [...tags, v], flashIndex: null };
}

export function removeTag(tags: string[], index: number): string[] {
  return tags.slice(0, index).concat(tags.slice(index + 1));
}

export function isAddBlocked(tags: string[]): boolean {
  return tags.length >= MAX_SEED_TAGS;
}
