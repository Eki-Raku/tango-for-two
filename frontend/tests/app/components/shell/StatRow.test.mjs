import assert from "node:assert/strict";
import test from "node:test";

import {
  formatStatValue,
  normalizeStatItems,
  MAX_VISIBLE_STATS,
} from "../../../../app/components/shell/statRowModel.ts";

test("MAX_VISIBLE_STATS = 4 (spec § 5.1)", () => {
  assert.equal(MAX_VISIBLE_STATS, 4);
});

test("formatStatValue: number passes through with tabular separators implied", () => {
  assert.equal(formatStatValue(128), "128");
  assert.equal(formatStatValue(0), "0");
});

test("formatStatValue: string passes through verbatim", () => {
  assert.equal(formatStatValue("0.1.0"), "0.1.0");
  assert.equal(formatStatValue("—"), "—");
});

test("formatStatValue: NaN renders as em dash (data-defensive seam)", () => {
  assert.equal(formatStatValue(NaN), "—");
});

test("formatStatValue: Infinity renders as em dash", () => {
  assert.equal(formatStatValue(Infinity), "—");
  assert.equal(formatStatValue(-Infinity), "—");
});

test("normalizeStatItems: returns items as-is when within limit", () => {
  const items = [{ value: 128, label: "总览" }, { value: 32, label: "短期" }];
  assert.deepEqual(normalizeStatItems(items), items);
});

test("normalizeStatItems: truncates beyond MAX_VISIBLE_STATS", () => {
  const items = [
    { value: 1, label: "a" }, { value: 2, label: "b" },
    { value: 3, label: "c" }, { value: 4, label: "d" },
    { value: 5, label: "e" },
  ];
  const out = normalizeStatItems(items);
  assert.equal(out.length, 4);
  assert.equal(out[3].label, "d");
});

test("normalizeStatItems: empty array stays empty (rule 3: no data → no row)", () => {
  assert.deepEqual(normalizeStatItems([]), []);
});

test("normalizeStatItems: undefined input returns empty array", () => {
  assert.deepEqual(normalizeStatItems(undefined), []);
});
