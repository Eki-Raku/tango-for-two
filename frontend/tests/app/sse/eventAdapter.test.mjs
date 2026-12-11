import assert from "node:assert/strict";
import test from "node:test";

import { adaptSseEvent } from "../../../app/sse/eventAdapter.ts";

test("adapts a V2 event envelope while preserving its nested payload", () => {
  const event = adaptSseEvent({
    event: "humanized_reply_part",
    id: "00000000-0000-4000-8000-000000000042",
    data: JSON.stringify({
      event_type: "humanized_reply_part",
      schema_version: 2,
      event_id: "00000000-0000-4000-8000-000000000042",
      occurred_at: 1_721_234_567.25,
      account_id: "account-v2",
      payload: { role_id: 7, history_id: 42, content: "hello" },
      role_id: 7,
      history_id: 42,
      content: "hello",
    }),
  });

  assert.equal(event?.eventType, "humanized_reply_part");
  assert.equal(event?.eventId, "00000000-0000-4000-8000-000000000042");
  assert.equal(event?.accountId, "account-v2");
  assert.equal(event?.payload.history_id, 42);
  assert.equal(event?.payload.content, "hello");
});

test("rejects frames without the current envelope", () => {
  const data = JSON.stringify({ event_type: "chat_reply", role_id: 7 });
  assert.equal(adaptSseEvent({ event: "chat_reply", id: "stream-id", data }), null);
  assert.equal(adaptSseEvent({ event: "message", data: "not-json" }), null);
});

test("adapts all realtime event families through the same contract", () => {
  for (const eventType of [
    "chat_reply",
    "proactive_message",
    "humanized_reply",
    "humanized_reply_part",
    "humanized_reply_typing",
    "humanized_reply_failed",
    "channel_event",
    "channel_message",
  ]) {
    const event = adaptSseEvent({
      event: eventType,
      id: "stream-id",
      data: JSON.stringify({ schema_version: 2, event_type: eventType, payload: { role_id: 7 } }),
    });
    assert.equal(event?.eventType, eventType);
    assert.equal(event?.payload.role_id, 7);
  }
});
