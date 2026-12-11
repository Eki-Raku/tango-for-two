import assert from "node:assert/strict";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";
import {
  resolveSettingsDestination,
  personalSettingsDestinations,
} from "../../../../app/pages/Settings/settingsNavigation.ts";

const settingsSource = readSourceFamily(
  new URL("../../../../app/pages/Settings/Settings.tsx", import.meta.url),
  "utf8",
);

function resolve(query, permissions = []) {
  const allowed = new Set(permissions);
  const destinations = personalSettingsDestinations(permission => allowed.has(permission));
  return resolveSettingsDestination(new URLSearchParams(query), destinations);
}

test("current settings links resolve to permitted sections and model panels", () => {
  const permissions = ["settings.models.view", "models.personal", "settings.view"];
  assert.equal(resolve("tab=models", permissions).panel, "personal");
  assert.equal(resolve("tab=models&panel=connections", permissions).panel, "connections");
  assert.equal(resolve("tab=models&panel=search", permissions).panel, "search");
  assert.equal(resolve("tab=models&panel=search").restricted, true);
  assert.equal(resolve("tab=notifications", permissions).destination.id, "notifications");
  assert.equal(resolve("tab=models&panel=unrecognized", permissions).panel, "personal");
});

test("current settings permission checks do not expose console settings", () => {
  assert.equal(resolve("tab=models").restricted, true);
  assert.equal(resolve("tab=notifications").restricted, true);
  assert.equal(resolve("tab=users", ["accounts.view"]).destination.id, "appearance");
});

test("appearance theme settings stay local to the device without account sync", () => {
  assert.doesNotMatch(settingsSource, /saveLocalConfig|syncAccount/);
  assert.match(settingsSource, /applyTheme\(value\)/);
});
