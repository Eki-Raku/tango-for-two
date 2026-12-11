import assert from "node:assert/strict";
import test from "node:test";
import { capabilityStateLabel } from "../../../../app/pages/Capabilities/capabilityNodes.ts";

test("temporary restrictions preserve the user's enabled choice", () => {
  assert.equal(capabilityStateLabel({ enabled: true, effective: false, reason: "quiet_hours" }), "已开启 · 免打扰中");
  assert.equal(capabilityStateLabel({ enabled: true, effective: false, reason: "role_proactive_disabled" }), "已开启 · 需允许主动联系");
  assert.equal(capabilityStateLabel({ enabled: false, reason: "quiet_hours" }), "未开启");
});
test("unknown restrictions and previous failures are never shown as fully available", () => {
  assert.equal(capabilityStateLabel({ enabled: true, effective: false, reason: "new_reason" }), "已开启 · 暂不分享");
  assert.equal(capabilityStateLabel({ enabled: true, last_outcome: { state: "model_failed" } }), "已开启 · 上次未完成");
  assert.equal(capabilityStateLabel({ enabled: true, life: { reason: "daily_generation_limit", last_outcome: { state: "model_failed" } } }), "已开启 · 等待下一次日常活动");
});

test("关闭兴趣时已有项目或候选明确显示暂停，空项目保持未开启", () => {
  for (const project of [{ active: true }, { paused: true }, { candidate: true }])
    assert.equal(capabilityStateLabel({ enabled: false, projects: [project] }), "未开启 · 项目已暂停");
  assert.equal(capabilityStateLabel({ enabled: false, projects: [{ status: "completed" }] }), "未开启");
  assert.equal(capabilityStateLabel({ enabled: false, projects: [] }), "未开启");
  assert.equal(capabilityStateLabel(undefined), "读取中");
});
