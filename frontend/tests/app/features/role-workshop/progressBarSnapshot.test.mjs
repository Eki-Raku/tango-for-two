import assert from "node:assert/strict";
import test from "node:test";

import { describeProgressBar } from "../../../../app/features/role-workshop/progressBarModel.ts";

test("stage 1 → first dot current, others pending", () => {
  const dots = describeProgressBar(1);
  assert.equal(dots[0].state, "current");
  assert.equal(dots[1].state, "pending");
  assert.equal(dots[2].state, "pending");
  assert.equal(dots.length, 3);
});

test("stage 3 → first two done, third current", () => {
  const dots = describeProgressBar(3);
  assert.equal(dots[0].state, "done");
  assert.equal(dots[1].state, "done");
  assert.equal(dots[2].state, "current");
  assert.equal(dots.length, 3);
});

test("each dot has a label from PROGRESS_STEPS", () => {
  const dots = describeProgressBar(1);
  assert.equal(dots[0].label, "基本信息");
  assert.equal(dots[1].label, "角色设定");
  assert.equal(dots[2].label, "初始记忆");
});

test("dots N <= currentStage are clickable", () => {
  const dots = describeProgressBar(3);
  assert.equal(dots[0].clickable, true);
  assert.equal(dots[1].clickable, true);
  assert.equal(dots[2].clickable, true);
  assert.equal(dots.length, 3);
});
