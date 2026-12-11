import assert from "node:assert/strict";
import test from "node:test";

import { APP_ERROR_MESSAGES, lookupUserMessage } from "../../../app/lib/error-messages.ts";
import { findVoiceLintHits } from "../../../app/lib/voice-lint.ts";

test("lookupUserMessage returns safe local copy and undefined for unknown code", () => {
  assert.equal(lookupUserMessage("LLM-3004"), "模型请求未被接受，请稍后重试或检查配置");
  assert.equal(lookupUserMessage("NOPE-0000"), undefined);
});

test("every error message passes voice-lint", () => {
  for (const [code, message] of Object.entries(APP_ERROR_MESSAGES)) {
    const hits = findVoiceLintHits(message);
    assert.equal(
      hits.length,
      0,
      `Error code ${code} message "${message}" violated voice-lint rules: ${JSON.stringify(hits)}`
    );
  }
});
