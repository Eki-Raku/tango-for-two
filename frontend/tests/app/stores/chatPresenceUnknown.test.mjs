import { assert, test, useChatStore } from "./chatStorePresence.support.mjs";
import { presenceFromStatusApi } from "../../../app/stores/chat/presenceParsing.ts";

test("first-created role without a current block does not claim free time", () => {
  const presence = presenceFromStatusApi({ role_id: 10001, current: null, active_block: null, schedule_posture: "unknown" });
  assert.equal(presence.kind, "unknown");
  assert.equal(presence.label, "当前状态待确认");
  assert.equal(presence.source, "status_api");
});

test("explicit free and blocked schedules retain their factual meanings", () => {
  assert.equal(presenceFromStatusApi({ current: { interruptibility: "free" } }).label, "现在有空");
  assert.equal(presenceFromStatusApi({ active_block: { interruptibility: "blocked", activity: "整理资料" } }).kind, "blocked");
  assert.equal(presenceFromStatusApi({ current: { interruptibility: "unknown", activity: "整理资料" } }).kind, "unknown");
});

for (const activity of ["陪阿尼亚睡前时间", "整理休息室", "讨论明天的会议"]) {
  test(`explicit availability is retained when the activity is ${activity}`, () => {
    const presence = presenceFromStatusApi({ current: {
      kind: "available", availability: "available", interruptibility: "free", activity,
    } });
    assert.equal(presence.kind, "available");
    assert.equal(presence.label, "现在有空");
  });
}

test("legacy free blocks also retain availability despite sleep words", () => {
  const presence = presenceFromStatusApi({ active_block: {
    interruptibility: "free", activity: "陪家人睡前聊天",
  } });
  assert.equal(presence.kind, "available");
});

for (const activity of ["哄阿尼亚入睡", "送家人到休息室"]) {
  test(`explicit delayed availability is retained when the activity is ${activity}`, () => {
    const presence = presenceFromStatusApi({ current: {
      kind: "delayed", availability: "delayed", interruptibility: "delayed", activity,
    } });
    assert.equal(presence.kind, "delayed");
    assert.match(presence.label, /可能晚点看到/);
  });
}

test("failed status read replaces stale free claim but preserves queued reply deadline", () => {
  const until = Date.now() / 1000 + 300;
  useChatStore.setState({ isAwaitingHumanizedReply: true, rolePresence: { kind: "available", label: "现在有空", until, detail: "预计稍后看到", source: "status_api", updatedAt: 1 } });
  useChatStore.getState().applyRolePresenceStatus(null);
  assert.equal(useChatStore.getState().rolePresence.kind, "unknown");
  assert.equal(useChatStore.getState().rolePresence.label, "当前状态待确认");
  assert.equal(useChatStore.getState().rolePresence.until, until);
  assert.equal(useChatStore.getState().rolePresence.detail, "预计稍后看到");
});

test("status payload for a different requested role cannot overwrite current presence", () => {
  useChatStore.setState({ requestedRoleId: 10002, loadedRoleId: 10002, rolePresence: { kind: "blocked", label: "正在整理资料", source: "status_api", updatedAt: 1 } });
  useChatStore.getState().applyRolePresenceStatus({ role_id: 10001, current: { interruptibility: "free" } });
  assert.equal(useChatStore.getState().rolePresence.label, "正在整理资料");
});
