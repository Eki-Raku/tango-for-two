import assert from "node:assert/strict";
import test from "node:test";

import { applyAction, initialFieldState, isProfileComplete } from "../../../../app/features/role-workshop/cursorReducer.ts";

const candidates = {
  background: ["a"], speech_pattern: ["sa"], world_setting: ["w1"], extra_rules: ["r1"],
};

test("single-candidate fields initialize as directly editable values", () => {
  const state = initialFieldState(candidates);
  assert.equal(state.selections.background.value, "a");
  assert.equal("locked" in state.selections.background, false);
});

test("manual edit replaces a field without a confirmation state", () => {
  const state = applyAction(initialFieldState(candidates), candidates, {
    type: "MANUAL_EDIT", field: "background", value: "我自己写的",
  });
  assert.equal(state.selections.background.value, "我自己写的");
  assert.equal(isProfileComplete(state), true);
});

test("blank placeholder prevents advancing until the player fills it", () => {
  assert.equal(isProfileComplete(initialFieldState({ ...candidates, background: [""] })), false);
});
