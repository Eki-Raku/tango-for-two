import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

// profile 结果回写迁至 useWorkshopTaskOutcome 后，Shell 契约走 family 读取。
const shellSource = readSourceFamily(new URL("../../../../app/features/role-workshop/WorkshopShell.tsx", import.meta.url));
const typesSource = readFileSync(new URL("../../../../app/features/role-workshop/types.ts", import.meta.url), "utf8");
const payloadSource = readFileSync(new URL("../../../../app/features/role-workshop/workshopCreatePayload.ts", import.meta.url), "utf8");
const pickerUrl = new URL("../../../../app/features/role-workshop/stages/Step3StickerPicker.tsx", import.meta.url);

test("workshop loads the account sticker library in step 3 and submits selected IDs", () => {
  assert.match(typesSource, /user_sticker_ids\?: number\[\]/);
  assert.match(shellSource, /useWorkshopStickerLibrary/);
  assert.match(payloadSource, /selectedStickerUrls/);
  assert.match(payloadSource, /user_sticker_ids:/);
});

test("step 3 exposes an explicit image-based sticker selector", () => {
  assert.equal(existsSync(pickerUrl), true);
  const pickerSource = readFileSync(pickerUrl, "utf8");
  assert.match(pickerSource, /AuthenticatedAssetImage/);
  assert.match(pickerSource, /assetUrl=\{reference\.url\}/);
  assert.match(pickerSource, /aria-pressed/);
  assert.match(pickerSource, /账号表情库/);
});
