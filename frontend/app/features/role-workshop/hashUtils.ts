import type { FieldKey } from "./types";

function djb2(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

export function computeQueryHash(input: { name: string; sourceWork: string; immersion: boolean }): string {
  return djb2(`${input.name.trim()}|${input.sourceWork.trim()}|${input.immersion ? 1 : 0}`);
}

export function computeProfileHash(profile: Record<FieldKey, string>): string {
  const order: FieldKey[] = ["background", "speech_pattern", "world_setting", "extra_rules"];
  return djb2(order.map((k) => `${k}:${profile[k]}`).join(" "));
}
