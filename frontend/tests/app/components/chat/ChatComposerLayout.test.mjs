import assert from "node:assert/strict";
import test from "node:test";

import { getChatComposerLayout, measureChatComposerHeight } from "../../../../app/components/chat/ChatComposer.tsx";

test("critical long input remains multiline and never collapses while successive measurements use the same width", () => {
  const measurements = [106, 106, 106, 106].map((scrollHeight) => measureChatComposerHeight({
    lineHeight: 24,
    scrollHeight,
  }));

  assert.deepEqual(measurements.map(({ height }) => height), [106, 106, 106, 106]);
  assert.deepEqual(measurements.map(({ isMultiline }) => isMultiline), [true, true, true, true]);
});

test("deleting a long input restores one line without changing the height calculation contract", () => {
  const long = measureChatComposerHeight({ lineHeight: 24, scrollHeight: 106 });
  const short = measureChatComposerHeight({ lineHeight: 24, scrollHeight: 34 });

  assert.equal(long.isMultiline, true);
  assert.equal(short.isMultiline, false);
  assert.ok(short.height < long.height);
});

test("typing across the line threshold keeps input width and attachment controls stable", () => {
  const short = getChatComposerLayout(false);
  const long = getChatComposerLayout(true);
  assert.deepEqual(short, long);
  assert.ok(short.textareaClassName.includes("flex-none"));
  assert.ok(short.composerClassName.includes("flex-col"));
  assert.ok(short.actionsClassName.includes("w-full"));
  assert.ok(short.actionsClassName.includes("justify-between"));
});
