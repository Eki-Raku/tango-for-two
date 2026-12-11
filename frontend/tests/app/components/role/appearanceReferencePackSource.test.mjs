import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const componentUrl = new URL("../../../../app/components/role/AppearanceReferencePack.tsx", import.meta.url);

test("shared appearance reference pack owns remote asset and async management contracts", () => {
  assert.equal(existsSync(componentUrl), true, "shared reference pack must exist");
  const source = readFileSync(componentUrl, "utf8");
  assert.match(source, /backendPath\?: string/);
  assert.match(source, /maxReferences\?: number/);
  assert.match(source, /AuthenticatedAssetImage/);
  assert.match(source, /assetUrl=\{reference\.url\}/);
  assert.match(source, /onDeleteReference: \(url: string\) => void \| Promise<void>/);
  assert.match(source, /await Promise\.resolve\(onDeleteReference\(url\)\)/);
  assert.match(source, /Trash2/);
  assert.match(source, /FileUp/);
  assert.match(source, /aria-pressed/);
  assert.match(source, /workshop-reference-evidence/);
  assert.match(source, /reference\.evidenceLabel/);
});
