import assert from "node:assert/strict";
import test from "node:test";
import { formatDate } from "../../../../app/features/memory/memoryGraphCanvasShared.ts";

test("naive UTC memory dates match explicit UTC and offset dates", () => {
  assert.equal(formatDate("2026-09-24T15:30:00"), formatDate("2026-09-24T15:30:00Z"));
  assert.equal(formatDate("2026-09-24T15:30:00"), formatDate("2026-09-24T23:30:00+08:00"));
  assert.equal(formatDate(), "未记录");
});


test("memory display follows the account timezone even when browser timezone differs", () => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    assert.equal(formatDate("2026-10-07T02:34:34.132670", "Asia/Shanghai"), "10/07 10:34");
    assert.equal(formatDate("2026-10-07T02:36:26.788192Z", "Asia/Shanghai"), "10/07 10:36");
    assert.equal(formatDate("2026-10-07T05:12:00Z", "Asia/Shanghai"), "10/07 13:12");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("explicit display timezone is honored with midnight and DST boundaries", () => {
  assert.equal(formatDate("2026-10-07T02:34:34Z", "America/Los_Angeles"), "10/06 19:34");
  assert.equal(formatDate("2026-10-07T02:34:34Z", "UTC"), "10/07 02:34");
  assert.equal(formatDate("2026-01-07T02:34:34Z", "America/Los_Angeles"), "01/06 18:34");
  assert.equal(formatDate("2026-10-06T16:01:00Z", "Asia/Shanghai"), "10/07 00:01");
});

test("empty or invalid account timezone falls back without hiding invalid dates", () => {
  assert.equal(formatDate("2026-10-07T02:34:34Z"), "10/07 10:34");
  assert.equal(formatDate("2026-10-07T02:34:34Z", ""), "10/07 10:34");
  assert.equal(formatDate("2026-10-07T02:34:34Z", "invalid/zone"), "10/07 10:34");
  assert.equal(formatDate("not-a-date", "Asia/Shanghai"), "not-a-date");
  assert.equal(formatDate(undefined, "Asia/Shanghai"), "未记录");
});
