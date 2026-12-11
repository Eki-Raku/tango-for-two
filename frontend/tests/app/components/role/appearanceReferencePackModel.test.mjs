import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeAppearanceReferences,
  reconcilePinnedReference,
  removeAppearanceReference,
} from "../../../../app/components/role/appearanceReferencePackModel.ts";

const first = {
  url: "https://example.com/first.png",
  title: "First",
  source: "wiki.example",
};
const second = {
  url: "https://example.com/second.png",
  title: "Second",
  source: "manual_upload",
};

test("normalizeAppearanceReferences trims URLs and keeps the first stable occurrence", () => {
  const duplicate = { ...first, url: `  ${first.url}  `, title: "Duplicate" };

  assert.deepEqual(
    normalizeAppearanceReferences([duplicate, first, { ...second }, { url: "" }]),
    [{ ...duplicate, url: first.url }, second],
  );
});

test("removeAppearanceReference returns a new list without the selected URL", () => {
  const original = [first, second];
  const next = removeAppearanceReference(original, first.url);

  assert.deepEqual(next, [second]);
  assert.deepEqual(original, [first, second]);
});

test("reconcilePinnedReference clears a pin whose card was removed", () => {
  assert.equal(reconcilePinnedReference(first.url, [first, second]), first.url);
  assert.equal(reconcilePinnedReference(first.url, [second]), null);
  assert.equal(reconcilePinnedReference(null, [first]), null);
});
