import assert from "node:assert/strict";
import test from "node:test";

import { chatActivityIndicator, compactRoleStatusLabel, ROLE_STATUS_LABELS } from "../../../../app/components/layout/roleStatusLabel.ts";


test("all public role statuses use the four-value dictionary", () => {
  assert.deepEqual(Object.values(ROLE_STATUS_LABELS), ["在线", "离线", "忙碌", "未知"]);
  for (const [kind, label] of Object.entries({ available: "在线", delayed: "忙碌", blocked: "忙碌", sleeping: "离线", typing: "在线", unknown: "未知" })) {
    assert.equal(compactRoleStatusLabel({ connected: true, kind }), label);
    assert.equal(compactRoleStatusLabel({ connected: false, kind }), "未知");
  }
});

test("recoverable auth failures retain their safe reason in the retry shell", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../../../../app/components/layout/MainLayout.tsx", import.meta.url), "utf8");
  assert.match(source, /const authError = useAuthStore\(\(state\) => state\.error\);/);
  assert.match(source, /\{authError\?\.message \|\| "暂时无法连接服务"\}/);
});

test("life projection maps sleep to offline and insufficient data to unknown", () => {
  for (const [presence_state, label] of Object.entries({ available: "在线", occupied: "忙碌", quiet: "离线", away: "未知", unknown: "未知", unsupported: "未知", toString: "未知" })) {
    const options = { snapshot: { role_id: 7, presence_state }, roleId: 7, status: "current" };
    assert.equal(chatActivityIndicator(options).label, label);
    assert.equal(chatActivityIndicator({ ...options, status: "updating" }).label, label);
    assert.equal(chatActivityIndicator({ ...options, isTyping: true }).label, label);
    assert.equal(chatActivityIndicator({ ...options, status: "updating", isTyping: true }).label, label);
    for (const status of ["historical", "unavailable"]) {
      assert.equal(chatActivityIndicator({ ...options, status }).label, "未知");
    }
    assert.equal(chatActivityIndicator({ ...options, roleId: 8 }).label, "未知");
  }
});

test("missing snapshots stay unknown; scoped typing is evidence of being online", () => {
  const options = { snapshot: null, roleId: 7, status: "updating" };
  assert.equal(chatActivityIndicator(options).label, "未知");
  assert.equal(chatActivityIndicator({ ...options, isTyping: true }).label, "在线");
  assert.equal(chatActivityIndicator({ ...options, roleId: 0, isTyping: true }).label, "未知");
});
