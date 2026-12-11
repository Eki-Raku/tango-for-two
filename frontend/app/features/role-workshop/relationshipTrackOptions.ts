import type { RelationshipTrack } from "./types";

export const DEFAULT_RELATIONSHIP_TRACK: RelationshipTrack = "companion";

export const DEFAULT_ALLOW_INTIMATE_RELATIONSHIP = false;

export function normalizeAllowIntimateRelationship(value: unknown): boolean {
  return value === true;
}
