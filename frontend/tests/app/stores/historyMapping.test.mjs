import assert from "node:assert/strict";
import test from "node:test";

import { mapHistoryToMessages, mergeFreshHistoryWithConcurrentMessages } from "../../../app/stores/chat/historyMapping.ts";

test("history preserves explicit action and quote types without classifying old text", () => {
  const quote = { id: 1, role: "user", message: "推开门", message_type: "action", has_image: false };
  const messages = mapHistoryToMessages([
    { id: 1, role: "user", message: "推开门", message_type: "action", interaction_mode: "scene" },
    { id: 2, role: "assistant", message: "进来吧。", message_type: "text", interaction_mode: "scene", reply_to: quote },
    { id: 3, role: "assistant", message: "*微笑*" },
  ]);
  assert.equal(messages[0].messageType, "action");
  assert.equal(messages[0].interactionMode, "scene");
  assert.deepEqual(messages[1].replyTo, quote);
  assert.equal(messages[2].messageType, "text");
  assert.equal(messages[2].content, "*微笑*");
  assert.equal(messages[2].interactionMode, undefined);
});

for (const absentJob of [undefined, 0]) {
  test(`overlapping history without a job (${absentJob}) retains a received send acknowledgement`, () => {
    const live = { id: "13", role: "user", content: "synthetic", timestamp: 10, deliveryState: "sent", jobId: 8, chapterId: 5 };
    const fresh = { ...live, jobId: absentJob, source: "history" };
    const merged = mergeFreshHistoryWithConcurrentMessages([fresh], new Set(["13"]), [live]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].jobId, 8);
    assert.equal(merged[0].source, "history");
    assert.equal(fresh.jobId, absentJob);
  });
}

test("history with an explicit job and failure remains authoritative", () => {
  const live = { id: "13", role: "user", content: "synthetic", timestamp: 10, deliveryState: "sent", jobId: 8 };
  const fresh = { ...live, jobId: 9, deliveryState: "failed", source: "history" };
  assert.deepEqual(mergeFreshHistoryWithConcurrentMessages([fresh], new Set(["13"]), [live]), [fresh]);
});

for (const enqueueRejected of [true, false]) {
  test(`history refresh retains local failed send without granting retry rights (${enqueueRejected})`, () => {
    const live = { id: "123-user", role: "user", content: "synthetic", timestamp: 10, deliveryState: "failed", isOptimistic: false, enqueueRejected };
    assert.deepEqual(mergeFreshHistoryWithConcurrentMessages([], new Set([live.id]), [live]), [live]);
    assert.deepEqual(mergeFreshHistoryWithConcurrentMessages([], new Set([live.id]), []), []);
  });
}

test("a durable operation reconciles its failed draft while identical text with another operation remains", () => {
  const draft = { id: "pending-user", role: "user", content: "同一句话", renderKey: "pending-user", deliveryState: "failed", clientOperationId: "original" };
  const separateDraft = { ...draft, id: "separate-user", clientOperationId: "separate" };
  const [durable] = mapHistoryToMessages([{ id: 21, role: "user", message: draft.content, client_operation_id: "original" }]);
  const merged = mergeFreshHistoryWithConcurrentMessages([durable], new Set([draft.id, separateDraft.id]), [draft, separateDraft]);
  assert.deepEqual(merged, [{ ...durable, renderKey: draft.renderKey }, separateDraft]);
});

test("replaying partial acknowledgements preserves one row and the same render key per independent send", () => {
  // All three sends have identical text; only the operation ID identifies a retry.
  const drafts = ["a", "b", "c"].map(key => ({
    id: `draft-${key}`, renderKey: `key-${key}`, clientOperationId: key,
    role: "user", content: "同一句话", deliveryState: "failed",
  }));
  const durable = drafts.map((message, i) => mapHistoryToMessages([{
    id: i + 10, role: "user", client_operation_id: message.clientOperationId, message: message.content,
  }])[0]);
  for (let mask = 0; mask < 1 << drafts.length; mask++) {
    const accepted = durable.filter((_, i) => mask & (1 << i));
    for (const history of [accepted, [...accepted].reverse()]) {
      for (const messages of [drafts, [...drafts].reverse()]) {
        const baseline = new Set(messages.map(message => message.id));
        const result = mergeFreshHistoryWithConcurrentMessages(history, baseline, messages);
        assert.equal(result.length, drafts.length);
        for (const [i, draft] of drafts.entries()) {
          const matches = result.filter(row => row.clientOperationId === draft.clientOperationId);
          assert.deepEqual(matches, [mask & (1 << i) ? { ...durable[i], renderKey: draft.renderKey } : draft]);
        }
        assert.deepEqual(mergeFreshHistoryWithConcurrentMessages(history, new Set(result.map(row => row.id)), result), result);
      }
    }
  }
});
