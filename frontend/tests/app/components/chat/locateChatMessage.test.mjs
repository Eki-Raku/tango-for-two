import assert from "node:assert/strict";
import test from "node:test";
import { focusChatMessage } from "../../../../app/components/chat/locateChatMessage.ts";

test("focuses an existing message without changing its scroll target", () => {
  const calls = [];
  const element = { scrollIntoView: options => calls.push(options), focus: options => calls.push(options) };
  assert.equal(focusChatMessage(60, {
    querySelector: selector => { assert.equal(selector, '[data-message-id="60"]'); return element; },
  }, true), true);
  assert.deepEqual(calls, [{ block: "center", behavior: "instant" }, { preventScroll: true }]);
});

test("a missing message is left to the context window", () => {
  assert.equal(focusChatMessage(60, { querySelector: () => null }, false), false);
});
