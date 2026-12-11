import assert from "node:assert/strict";
import test from "node:test";
import { personalSettingsDestinations, resolveSettingsDestination } from "../../../../app/pages/Settings/settingsNavigation.ts";

test("a model subpanel keeps its requested destination and both required permissions", () => {
  const permissions = ["settings.models.view", "models.personal", "settings.usage.view", "settings.view",
    "settings.guide.view", "settings.about.view"];
  const tabRequirements = {
    appearance: [], models: permissions.slice(0, 2), usage: [permissions[2]],
    notifications: [permissions[3]], guide: [permissions[4]], about: [permissions[5]],
  };
  for (let mask = 0; mask < 2 ** permissions.length; mask++) {
    const granted = new Set(permissions.filter((_, i) => mask & (1 << i)));
    const destinations = personalSettingsDestinations(permission => granted.has(permission));
    for (const requested of [...Object.keys(tabRequirements), "retired", ""]) {
      const tab = Object.hasOwn(tabRequirements, requested) ? requested : "appearance";
      for (const requestedPanel of ["search", "connections", "personal", "unknown", ""]) {
        const params = new URLSearchParams();
        if (requested) params.set("tab", requested);
        if (requestedPanel) params.set("panel", requestedPanel);
        const actual = resolveSettingsDestination(params, destinations);
        const modelPanel = ["search", "connections"].includes(requestedPanel) ? requestedPanel : "personal";
        assert.deepEqual([actual.tab, actual.panel, actual.restricted], [
          tab, tab === "models" ? modelPanel : undefined, !tabRequirements[tab].every(p => granted.has(p)),
        ], `permission mask ${mask} / ${params}`);
      }
    }
  }
});
