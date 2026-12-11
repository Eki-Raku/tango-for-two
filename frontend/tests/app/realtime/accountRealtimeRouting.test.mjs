import assert from "node:assert/strict";
import test from "node:test";
import { accountRealtimeRoute } from "../../../app/realtime/accountRealtimeRouting.ts";
import { notificationPreview } from "../../../app/realtime/notificationPrivacy.ts";

const active = { accountId: "account-a", chatAllowed: true, chatOpen: true, roleId: 7, conversation: { chapterId: 3, lineageId: "world-a" } };
const frame = (type = "humanized_reply_part", payload = {}, accountId = "account-a") => ({
  id: "stream-17",
  data: JSON.stringify({ schema_version: 2, event_type: type, account_id: accountId, occurred_at: 1700000000000,
    payload: { role_id: 7, chapter_id: 3, lineage_id: "world-a", history_id: 17, content: "合成回复", ...payload },
  }),
});

test("only an authenticated account can route a realtime event", () => {
  assert.equal(accountRealtimeRoute(frame(undefined, {}, "account-b"), active), null);
  assert.equal(accountRealtimeRoute(frame(undefined, {}, ""), active), null);
  assert.equal(accountRealtimeRoute(frame("world_state_changed", {}, "account-b"), active), null);
  assert.equal(accountRealtimeRoute({ data: "not JSON" }, active), null);
  assert.equal(accountRealtimeRoute(frame(undefined, { role_id: true }), active), null);
  const event = accountRealtimeRoute(frame(), active);
  assert.equal(event.kind, "delivery");
  assert.equal(event.eventId, "stream-17");
  assert.equal(event.historyId, 17);
  assert.equal(event.payload.timestamp, 1700000000);
  assert.equal(event.isCurrentConversation, true);
  for (const type of ["chat_reply", "humanized_reply", "humanized_reply_part"]) {
    assert.equal(accountRealtimeRoute(frame(type), active)?.kind, "delivery");
  }
});

test("delivery outside the open role and world keeps its own unread address", () => {
  for (const payload of [{ role_id: 9 }, { chapter_id: 4 }, { lineage_id: "world-b" }]) {
    const event = accountRealtimeRoute(frame("proactive_message", payload), active);
    assert.equal(event.kind, "delivery");
    assert.equal(event.isCurrentConversation, false);
    assert.equal(event.proactive, true);
  }
  assert.equal(accountRealtimeRoute(frame(undefined, { lineage_id: null }), active), null);
  const closed = accountRealtimeRoute(frame(), { ...active, chatOpen: false });
  assert.equal(closed?.kind, "delivery");
  assert.equal(closed.isCurrentConversation, false);
  assert.equal(accountRealtimeRoute(frame(), { ...active, chatAllowed: false }), null);
  const pendingLineage = accountRealtimeRoute(frame(), { ...active, conversation: { chapterId: 3, lineageId: null } });
  assert.equal(pendingLineage?.kind, "delivery");
  assert.equal(pendingLineage.isCurrentConversation, true);
});

test("typing and failure controls belong only to the live conversation", () => {
  for (const type of ["humanized_reply_typing", "humanized_reply_stopped", "humanized_reply_failed", "humanized_reply_silenced", "humanized_input_typing"]) {
    const routed = accountRealtimeRoute(frame(type), active);
    assert.equal(routed?.kind, "chat");
    assert.equal(routed.type, type);
    assert.equal(accountRealtimeRoute(frame(type, { chapter_id: 9 }), active), null);
    assert.equal(accountRealtimeRoute(frame(type, { lineage_id: "world-b" }), active), null);
    assert.equal(accountRealtimeRoute(frame(type), { ...active, chatOpen: false }), null);
  }
  assert.deepEqual(accountRealtimeRoute(frame("world_state_changed", { kinds: ["schedule"], dates: ["2026-11-19"] }), { ...active, chatAllowed: false }), {
    kind: "world", detail: { roleId: 7, kinds: ["schedule"], dates: ["2026-11-19"], reason: "" },
  });
});

test("notification title and body reveal only the selected privacy level", () => {
  const preview = level => notificationPreview(level, "T²", "角色名", "密".repeat(130));
  assert.equal(preview("off"), null);
  assert.equal(preview("invalid"), null);
  assert.deepEqual(preview("generic_message"), { title: "T²", body: "你有一条新消息" });
  assert.deepEqual(preview("role_only"), { title: "角色名", body: "发来一条消息" });
  assert.deepEqual(preview("full_preview"), { title: "角色名", body: "密".repeat(80) });
});
