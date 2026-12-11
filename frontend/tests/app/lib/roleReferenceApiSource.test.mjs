import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readApiSource } from "../../helpers/apiSourceForTests.mjs";

const apiSource = readApiSource();

test("role API exposes dedicated visual reference upload and delete contracts", () => {
  assert.match(apiSource, /type RoleVisualReferencesResponse/);
  assert.match(apiSource, /type VisualReferenceEvidence/);
  assert.match(apiSource, /visual_reference_evidence: VisualReferenceEvidence\[\]/);
  assert.match(apiSource, /uploadVisualReference\(roleId: number, file: File/);
  assert.match(apiSource, /formData\.append\("reference_file", file\)/);
  assert.match(apiSource, /requestForm<RoleVisualReferencesResponse>\("\/role\/visual-reference"/);
  assert.match(apiSource, /deleteVisualReference\(roleId: number, url: string/);
  assert.match(apiSource, /"\/role\/visual-reference\/delete"/);
});
