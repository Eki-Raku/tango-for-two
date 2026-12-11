import test from "node:test";
import assert from "node:assert/strict";
import { readCommit, businessInput, targetUtc, validateClockState, validateClockPreview } from "../app/features/settings/systemTools.ts";

test("version metadata never treats unknown or malformed commits as verified", () => {
  assert.equal(readCommit({ component: "frontend", commit: "unknown" }, "frontend"), "unknown");
  assert.throws(() => readCommit({ component: "backend", commit: "a".repeat(40) }, "frontend"));
  assert.throws(() => readCommit({ component: "frontend", commit: "abc123" }, "frontend"));
});

test("clock input uses explicit Shanghai time and rejects normalized invalid dates", () => {
  assert.equal(targetUtc("2026-10-25T08:30"), "2026-10-25T00:30:00.000Z");
  assert.equal(businessInput("2026-10-25T00:30:00.000Z"), "2026-10-25T08:30:00");
  assert.throws(() => targetUtc("2026-02-30T08:30"));
});

test("clock confirmation must match target and cannot override blockers", () => {
  const target = "2026-10-25T00:30:00.000Z";
  const preview = { scope: "account", account_id: "a", target_utc: target, direction: "backward", conflicts: [], blockers: [], can_apply: true, confirmation: "one-preview" };
  assert.equal(validateClockPreview(preview, target, "a"), preview);
  assert.throws(() => validateClockPreview({ ...preview, confirmation: "" }, target, "a"));
  assert.throws(() => validateClockPreview({ ...preview, blockers: ["busy"] }, target, "a"));
  assert.throws(() => validateClockPreview(preview, "2026-10-24T00:30:00.000Z", "a"));
  assert.throws(() => validateClockState({ ...preview, scope: "shared_stack" }, "a"));
  assert.throws(() => validateClockState(preview, "b"));
  assert.throws(() => validateClockPreview({ ...preview, conflicts: [{account_id:"b",role_id:1}] }, target, "a"));
});
