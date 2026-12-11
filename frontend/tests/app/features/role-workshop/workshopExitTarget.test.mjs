import assert from "node:assert/strict";
import test from "node:test";

import { resolveWorkshopExitTarget } from "../../../../app/features/role-workshop/workshopExitTarget.ts";

test("workshop returns only to an explicit supported source", () => {
  assert.equal(resolveWorkshopExitTarget({ returnTo: "/chat" }), "/chat");
  assert.equal(resolveWorkshopExitTarget({ returnTo: "/roles" }), "/roles");
  assert.equal(resolveWorkshopExitTarget({ returnTo: "/diary" }), "/roles");
  assert.equal(resolveWorkshopExitTarget(null), "/roles");
});
