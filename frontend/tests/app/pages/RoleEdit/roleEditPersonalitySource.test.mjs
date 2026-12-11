import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const roleEditSource = readSourceFamily(new URL("../../../../app/pages/RoleEdit/RoleEdit.tsx", import.meta.url), "utf8");
const publicStart = roleEditSource.indexOf('<div className="role-profile-layout"');
const developerStart = roleEditSource.indexOf('<ThemedDialog\n            open={devPanelOpen && !developerEditingLocked && canManageDeveloper}');
assert.notEqual(publicStart, -1, "role edit main section should exist");
assert.notEqual(developerStart, -1, "developer panel dialog should exist");
const publicSurface = readFileSync(new URL("../../../../app/pages/Capabilities/RelationshipSection.tsx", import.meta.url), "utf8");
const developerPanel = roleEditSource.slice(developerStart);

test("role edit public surface shows final personality only", () => {
  assert.match(publicSurface, /<T2ContextPanel label="查看心情细节"[\s\S]*<EmotionRadar/);
  assert.doesNotMatch(publicSurface, /最终人格图/);
  assert.match(publicSurface, /EmotionRadar/);
  assert.match(roleEditSource, /relationshipApi\.fetchAggregate/);
  assert.doesNotMatch(roleEditSource, /characterApi\.getBond/);
  assert.doesNotMatch(publicSurface, /onValueChange=\{\(value\) => updateBasePoint/);
  assert.doesNotMatch(publicSurface, /onValueChange=\{\(value\) => updateEventDelta/);
  assert.doesNotMatch(publicSurface, /resetEventDelta/);
  assert.doesNotMatch(publicSurface, /currentRole\.base_point\[dimension\.key\]/);
});

test("role edit developer panel uses the shared developer management permission", () => {
  assert.doesNotMatch(roleEditSource, /DEERTUBE/);
  assert.match(roleEditSource, /canManageDeveloper = can\("relationship.debug.manage"\)/);
  assert.doesNotMatch(roleEditSource, /isDeveloperSurfaceEnabled|developerUnlocked|platform\.usage\.view/);
  assert.match(developerPanel, /confirmLabel="关闭"\s+cancelLabel=\{null\}/);
  assert.match(developerPanel, /Layer 1/);
  assert.match(developerPanel, /Layer 2/);
  assert.match(developerPanel, /Layer 3/);
  assert.match(developerPanel, /updateBasePoint/);
  assert.match(developerPanel, /updateEventDelta/);
});
