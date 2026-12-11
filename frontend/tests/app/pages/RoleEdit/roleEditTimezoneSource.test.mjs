import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const timezoneHelpers = await import("../../../../app/pages/RoleEdit/roleTimezone.ts");

const source = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const timezoneStart = source.indexOf('<div className="mt-4">\n                  <p className="mb-2 block text-sm font-medium">角色时区</p>');
const timezoneEnd = source.indexOf('<RoleEditMediaSettings', timezoneStart);
assert.notEqual(timezoneStart, -1, "role timezone section should exist");
assert.notEqual(timezoneEnd, -1, "role timezone section should end before compact media");
const timezoneSection = source.slice(timezoneStart, timezoneEnd);

test("role timezone follows the user for null values and exposes an override toggle", () => {
  assert.match(timezoneSection, /跟随用户时区/);
  assert.match(timezoneSection, /<T2Checkbox/);
  assert.match(timezoneSection, /checked=\{isFollowingUserTimezone\}/);
  assert.match(source, /followsUserTimezone\(currentRole\?\.role_timezone\)/);
  assert.match(timezoneSection, /toggleRoleTimezone\(/);
});

test("role timezone override is selected from supported IANA values, not typed", () => {
  assert.match(source, /Intl\.supportedValuesOf\("timeZone"\)/);
  assert.match(timezoneSection, /<T2Combobox/);
  assert.match(timezoneSection, /normalizeRoleTimezone\(nextValue\)/);
  assert.doesNotMatch(timezoneSection, /<T2Input/);
  assert.match(timezoneSection, /searchTimezoneOptions/);
});

test("role timezone UI delegates state transitions to the production helpers", () => {
  assert.match(source, /buildRoleTimezoneOptions\(/);
  assert.match(source, /toggleRoleTimezone\(/);
  assert.match(source, /normalizeRoleTimezone\(currentRole\.role_timezone\)/);
  assert.match(source, /const saveRoleWithNormalizedTimezone/);
  assert.match(source, /updateCurrentRole\(\{ role_timezone: normalizedTimezone \}\)/);
});

test("role timezone normalizes null and whitespace values for direct saves", () => {
  assert.equal(timezoneHelpers.normalizeRoleTimezone(null), null);
  assert.equal(timezoneHelpers.normalizeRoleTimezone(""), null);
  assert.equal(timezoneHelpers.normalizeRoleTimezone("  \t "), null);
  assert.equal(timezoneHelpers.normalizeRoleTimezone(" Asia/Shanghai "), "Asia/Shanghai");
});

test("role timezone state helpers preserve unknown values and restore a draft after following", () => {
  assert.equal(timezoneHelpers.followsUserTimezone("  "), true);
  assert.equal(timezoneHelpers.followsUserTimezone("US/Eastern"), false);
  assert.deepEqual(
    timezoneHelpers.toggleRoleTimezone("US/Eastern", null, true, "Asia/Shanghai"),
    { roleTimezone: null, draft: "US/Eastern" },
  );
  assert.deepEqual(
    timezoneHelpers.toggleRoleTimezone(null, "US/Eastern", false, "Asia/Shanghai"),
    { roleTimezone: "US/Eastern", draft: "US/Eastern" },
  );
  assert.deepEqual(
    timezoneHelpers.buildRoleTimezoneOptions(["Asia/Shanghai", "UTC"], "US/Eastern", null),
    ["US/Eastern", "Asia/Shanghai", "UTC"],
  );
});

test("runtime timezone catalog keeps the valid browser timezone when enumeration is unavailable", () => {
  const catalog = timezoneHelpers.buildRuntimeRoleTimezoneCatalog(undefined, "Asia/Shanghai");
  assert.equal(catalog.defaultTimezone, "Asia/Shanghai");
  assert.deepEqual(catalog.timezones.slice(0, 2), ["Asia/Shanghai", "UTC"]);
  assert.ok(catalog.timezones.includes("Europe/London"));
  assert.ok(catalog.timezones.includes("America/New_York"));
  assert.ok(catalog.timezones.includes("Australia/Sydney"));
  assert.equal(new Set(catalog.timezones).size, catalog.timezones.length);
});

test("runtime timezone catalog adds browser UTC and valid aliases missing from enumeration", () => {
  assert.deepEqual(
    timezoneHelpers.buildRuntimeRoleTimezoneCatalog(["Asia/Shanghai"], "UTC"),
    { defaultTimezone: "UTC", timezones: ["UTC", "Asia/Shanghai"] },
  );
  assert.deepEqual(
    timezoneHelpers.buildRoleTimezoneOptions(["Asia/Shanghai", "UTC"], "US/Eastern", null),
    ["US/Eastern", "Asia/Shanghai", "UTC"],
  );
});

test("timezone controls are disabled while a role save is in flight", () => {
  assert.match(timezoneSection, /<T2Checkbox[\s\S]*?disabled=\{saving \|\| textEditingLocked\}/);
  assert.match(timezoneSection, /<T2Combobox[\s\S]*?disabled=\{saving \|\| textEditingLocked\}/);
});

test("turning off follow starts from account timezone and preserves a previous override", () => {
  const catalog = timezoneHelpers.buildRuntimeRoleTimezoneCatalog(["America/Los_Angeles"], "America/Los_Angeles", "Asia/Shanghai");
  assert.equal(catalog.defaultTimezone, "Asia/Shanghai");
  assert.ok(catalog.timezones.includes("Asia/Shanghai"));
  assert.deepEqual(timezoneHelpers.toggleRoleTimezone(null, null, false, catalog.defaultTimezone), { roleTimezone: "Asia/Shanghai", draft: "Asia/Shanghai" });
  assert.deepEqual(timezoneHelpers.toggleRoleTimezone(null, "US/Eastern", false, catalog.defaultTimezone), { roleTimezone: "US/Eastern", draft: "US/Eastern" });
});

test("invalid account timezone falls back to browser or UTC without creating invalid choices", () => {
  assert.equal(timezoneHelpers.buildRuntimeRoleTimezoneCatalog([], "Asia/Tokyo", "invalid/zone").defaultTimezone, "Asia/Tokyo");
  assert.deepEqual(timezoneHelpers.buildRuntimeRoleTimezoneCatalog([], "invalid/browser", "invalid/zone"), { defaultTimezone: "UTC", timezones: ["UTC"] });
});
