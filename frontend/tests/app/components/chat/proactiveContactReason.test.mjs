import assert from "node:assert/strict";
import test from "node:test";

import {
  proactiveContactReason,
  proactiveFeedbackCapabilities,
} from "../../../../app/components/chat/proactiveContactReason.ts";


test("proactiveContactReason maps only safe gender-neutral event reasons", () => {
  assert.equal(proactiveContactReason({ event_type: "care_check" }), "想来看看你现在过得怎么样");
  assert.equal(proactiveContactReason({ event_type: "memory_echo" }), "想起了你们聊过的一件事");
  assert.equal(proactiveContactReason({ event_type: "repair_offer" }), "想让刚才的气氛柔和一点");
  assert.equal(proactiveContactReason({ event_type: "unknown", title: "secret", summary: "raw" }), "只是想和你说说话");
  assert.equal(proactiveContactReason(undefined), "只是想和你说说话");
});


test("proactiveContactReason never renders upstream title summary or diagnostics", () => {
  const result = proactiveContactReason({
    event_type: "unknown",
    title: "private title",
    summary: "private summary",
    diagnostic: { prompt: "private diagnostic" },
  });

  assert.doesNotMatch(result, /private|prompt|diagnostic/);
});


test("proactiveFeedbackCapabilities preserves only explicit public booleans", () => {
  assert.deepEqual(proactiveFeedbackCapabilities({
    less_like_this: true,
    suppress_source: false,
    reduce_today: true,
    pause: false,
  }), {
    less_like_this: true,
    suppress_source: false,
    reduce_today: true,
    pause: false,
  });

  assert.deepEqual(proactiveFeedbackCapabilities({
    less_like_this: true,
    suppress_source: "yes",
    reduce_today: 1,
    pause: false,
  }), {
    less_like_this: true,
    suppress_source: false,
    reduce_today: false,
    pause: false,
  });
});


test("missing capability metadata fails closed", () => {
  assert.deepEqual(proactiveFeedbackCapabilities(undefined), {
    less_like_this: false,
    suppress_source: false,
    reduce_today: false,
    pause: false,
  });
});
