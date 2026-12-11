import assert from "node:assert/strict";
import test from "node:test";
import { notificationAccountScope, notificationBelongsToAccount, notificationRoundKey, notificationScrollDecision, parseNotificationTarget } from "../../../app/realtime/notificationTarget.ts";

test("notification click targets stay in their original account and backend", () => {
  const target = { scope: notificationAccountScope("https://one/", "u1"), roleId: 12, chapterId: 3, lineageId: "live", roundKey: "reply:job:5" };
  assert.deepEqual(parseNotificationTarget(JSON.stringify(target)), target);
  assert.equal(notificationBelongsToAccount(target, "https://one", "u1"), true);
  assert.equal(notificationBelongsToAccount(target, "https://two", "u1"), false);
  assert.equal(notificationBelongsToAccount(target, "https://one", "u2"), false);
  assert.equal(parseNotificationTarget({ ...target, roleId: 0 }), null);
  assert.equal(parseNotificationTarget({ ...target, chapterId: Number.MAX_SAFE_INTEGER + 1 }), null);
  assert.equal(parseNotificationTarget("broken"), null);
});

test("parts share a job identity but reply and proactive jobs never collide", () => {
  assert.equal(notificationRoundKey({ job_id: 5, history_id: 100 }, false), "reply:job:5");
  assert.equal(notificationRoundKey({ job_id: 5, history_id: 101 }, false), "reply:job:5");
  assert.equal(notificationRoundKey({ job_id: 5, source: "proactive_contact", proactive_event_id: 5 }, false), "proactive:job:5");
  assert.equal(notificationRoundKey({ job_id: 5 }, true), "proactive:job:5");
  assert.equal(notificationRoundKey({ history_id: 100 }, false), "reply:history:100");
  assert.equal(notificationRoundKey({}, false), null);
});

test("notification scrolling waits for matching history and rejects a different account, session or life", () => {
  const target = { scope: notificationAccountScope("https://one", "u1"), roleId: 12, chapterId: 3, lineageId: "live", roundKey: "reply:job:5" };
  const current = { backendPath: "https://one", accountId: "u1", sessionMatches: true, roleId: 12, loadedRoleId: 12, pending: false, chapterId: 3, lineageId: "live" };
  assert.equal(notificationScrollDecision(target, current), "scroll");
  for (const change of [{ pending: true }, { roleId: 13 }, { loadedRoleId: null }]) {
    assert.equal(notificationScrollDecision(target, { ...current, ...change }), "wait");
  }
  for (const change of [{ accountId: "u2" }, { backendPath: "https://two" }, { sessionMatches: false }, { chapterId: 4 }, { lineageId: "past" }]) {
    assert.equal(notificationScrollDecision(target, { ...current, ...change }), "ignore");
  }
});
