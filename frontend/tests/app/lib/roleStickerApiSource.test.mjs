import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";

const source = readApiSource();

test("role api preserves the 0008 sticker management contract beside 0009 chat metadata", () => {
  assert.match(source, /export type RoleSticker = {/);
  assert.match(source, /fetchStickers\(roleId: number/);
  assert.match(source, /uploadSticker\(roleId: number, file: File/);
  assert.match(source, /formData\.append\("sticker", file\)/);
  assert.match(source, /reorderStickers\(roleId: number, stickerIds: number\[\]/);
  assert.match(source, /body: { sticker_ids: stickerIds }/);
  assert.match(source, /deleteSticker\(roleId: number, stickerId: number/);
  const roleApiSlice = source.match(/export const roleApi = \{[\s\S]*?\n\};/)?.[0] ?? "";
  assert.doesNotMatch(roleApiSlice, /sticker_metadata|HumanizedReplyPart/);
});
