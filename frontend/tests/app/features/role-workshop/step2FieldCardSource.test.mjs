import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const cardSource = readFileSync(
  new URL("../../../../app/features/role-workshop/stages/Step2FieldCard.tsx", import.meta.url),
  "utf8",
);
const profileSource = readFileSync(
  new URL("../../../../app/features/role-workshop/stages/Step2Profile.tsx", import.meta.url),
  "utf8",
);
const shellSource = readFileSync(
  new URL("../../../../app/features/role-workshop/WorkshopShell.tsx", import.meta.url),
  "utf8",
);
const packUrl = new URL("../../../../app/components/role/AppearanceReferencePack.tsx", import.meta.url);
const packSource = existsSync(packUrl) ? readFileSync(packUrl, "utf8") : "";

test("optional reference pack is independent of text fields", () => {
  assert.match(profileSource, /AppearanceReferencePack/);
  assert.match(profileSource, /maxReferences=\{3\}/);
  assert.doesNotMatch(cardSource, /referenceOpen|manualReferences|查看参考图/);
  assert.doesNotMatch(cardSource, /workshop-reference-dialog/);
  assert.doesNotMatch(cardSource, /AppearanceReferencePack/);
  assert.match(profileSource, /referenceImages/);
  assert.match(profileSource, /onUploadReference/);
  assert.match(profileSource, /onDeleteReference/);
});

test("appearance reference assets receive the authenticated backend path", () => {
  assert.match(shellSource, /backendPath=\{config\.backendPath\}/);
  assert.match(profileSource, /backendPath\?: string/);
  assert.match(profileSource, /backendPath=\{backendPath\}/);
  assert.doesNotMatch(cardSource, /backendPath/);
});

test("reference card pack supports pin, delete, keyboard focus and icon-only upload", () => {
  assert.equal(existsSync(packUrl), true, "shared appearance reference pack must exist");
  assert.match(packSource, /pinnedUrl/);
  assert.match(packSource, /document\.addEventListener\("pointerdown"/);
  assert.match(packSource, /closest\(".*workshop-reference-pack-card.*"\)/);
  assert.match(packSource, /aria-pressed/);
  assert.match(packSource, /className="workshop-reference-pack-open"/);
  assert.doesNotMatch(packSource, /role="button"/);
  assert.match(packSource, /onDeleteReference/);
  assert.match(packSource, /<T2FileTrigger/);
  assert.match(readFileSync(new URL("../../../../app/components/ui/t2-file-trigger.tsx", import.meta.url), "utf8"), /type="file"/);
  assert.match(packSource, /image\/png,image\/jpeg,image\/webp/);
  assert.match(packSource, /FileUp/);
  assert.match(packSource, /Trash2/);
  assert.match(packSource, /AuthenticatedAssetImage/);
  assert.match(packSource, /assetUrl=\{reference\.url\}/);
  assert.doesNotMatch(packSource, />\s*上传参考图\s*</);
});
