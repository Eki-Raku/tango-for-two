import assert from "node:assert/strict";
import test from "node:test";

import { resolveSubmittedDraftOutcome } from "../../../../app/pages/Chat/chatDraftBehavior.ts";

test("successful send clears only the unchanged submitted draft", () => {
  assert.deepEqual(resolveSubmittedDraftOutcome({
    succeeded: true,
    submittedDraft: "hello",
    storedDraft: "hello",
    currentComposerDraft: "",
    hasNewerComposerEdit: false,
  }), {
    draftToRestore: null,
    shouldClearStoredDraft: true,
  });
});

test("successful send preserves a draft typed while the request was pending", () => {
  assert.deepEqual(resolveSubmittedDraftOutcome({
    succeeded: true,
    submittedDraft: "first",
    storedDraft: "second",
    currentComposerDraft: "second",
    hasNewerComposerEdit: true,
  }), {
    draftToRestore: null,
    shouldClearStoredDraft: false,
  });
});

test("failed send restores the original draft without a newer edit", () => {
  assert.deepEqual(resolveSubmittedDraftOutcome({
    succeeded: false,
    submittedDraft: "  keep my spacing  ",
    storedDraft: "  keep my spacing  ",
    currentComposerDraft: "",
    hasNewerComposerEdit: false,
  }), {
    draftToRestore: "  keep my spacing  ",
    shouldClearStoredDraft: false,
  });
});

test("failed send restores the submitted draft without overwriting a newer draft", () => {
  assert.deepEqual(resolveSubmittedDraftOutcome({
    succeeded: false,
    submittedDraft: "first",
    storedDraft: "second",
    currentComposerDraft: "second",
    hasNewerComposerEdit: true,
  }), {
    draftToRestore: "first\nsecond",
    shouldClearStoredDraft: false,
  });
});
