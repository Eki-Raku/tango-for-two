import assert from "node:assert/strict";
import test from "node:test";
import { lifeSnapshotDeadline } from "../../../../app/pages/Chat/useChatLifeSnapshot.ts";

test("snapshot boundary uses the role's offset rather than browser or display timezone", () => {
  assert.equal(lifeSnapshotDeadline({ current_activity_until: "2026-10-20T16:00:00+08:00" }), Date.parse("2026-10-20T08:00:00Z"));
  assert.equal(lifeSnapshotDeadline({ current_activity_until: "2026-10-21T00:00:00+08:00" }), Date.parse("2026-10-20T16:00:00Z"));
});

test("missing or malformed boundaries do not invent an expiry", () => {
  for (const snapshot of [null, {}, { current_activity_until: null }, { current_activity_until: "invalid" }]) assert.equal(lifeSnapshotDeadline(snapshot), null);
});
