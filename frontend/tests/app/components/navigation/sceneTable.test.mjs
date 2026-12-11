import assert from "node:assert/strict";
import test from "node:test";

import {
  SCENES,
  SHUTTER_ANGLE_POOL,
  cardTilt,
  findScene,
  pickShutterAngle,
} from "../../../../app/components/navigation/sceneTable.ts";

test("findScene maps root and nested paths to their owning scene", () => {
  assert.equal(findScene("/")?.path, "/chat");
  assert.equal(findScene("/chat/abc")?.path, "/chat");
  assert.equal(findScene("/memory")?.path, "/memory");
  assert.equal(findScene("/diary")?.path, "/memory");
  assert.equal(SCENES.find(scene => scene.path === "/memory").title, "记忆与日记");
  assert.equal(findScene("/settings/models")?.path, "/settings");
  assert.equal(findScene("/chatter"), undefined);
  assert.equal(findScene("/workshop")?.path, "/roles");
  assert.equal(findScene("/settings?tab=models")?.path, "/settings");
});

test("shutter angle uses the fixed scene angle or draws from the pool", () => {
  const chat = SCENES.find((scene) => scene.path === "/chat");
  const roles = SCENES.find((scene) => scene.path === "/roles");
  assert.equal(pickShutterAngle(chat, () => 0.99), 0);
  assert.equal(pickShutterAngle(roles, () => 0), SHUTTER_ANGLE_POOL[0]);
  assert.equal(pickShutterAngle(roles, () => 0.999), SHUTTER_ANGLE_POOL.at(-1));
});

test("card tilt follows only the slanted part of the seam and stays within ten degrees", () => {
  assert.equal(cardTilt(0), 0);
  assert.equal(cardTilt(90), 0);
  assert.equal(cardTilt(7), 7);
  assert.equal(cardTilt(-7), -7);
  assert.equal(cardTilt(83), -7);
  assert.equal(cardTilt(97), 7);
  for (const angle of [-180, -45, 30, 44, 135, 270]) {
    assert.ok(Math.abs(cardTilt(angle)) <= 10, `tilt for ${angle} should stay within ±10°`);
  }
});
