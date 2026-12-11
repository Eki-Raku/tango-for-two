import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTimezoneOptions,
  searchTimezoneOptions,
} from "../../../../app/pages/Profile/timezoneCatalog.ts";


test("timezone catalog exposes searchable region city and UTC offset labels", () => {
  const options = buildTimezoneOptions(["Asia/Shanghai", "America/New_York"], new Date("2026-07-29T00:00:00Z"));
  assert.match(options[0].label, /中国 · 上海 · UTC\+08:00/);
  assert.match(options[1].label, /美国 · 纽约 · UTC-04:00/);
  assert.equal(searchTimezoneOptions(options, "纽约")[0].value, "America/New_York");
});


test("timezone search matches IANA values as a fallback", () => {
  const options = buildTimezoneOptions(["Europe/Paris"], new Date("2026-01-01T00:00:00Z"));
  assert.equal(searchTimezoneOptions(options, "europe/paris")[0].value, "Europe/Paris");
});
