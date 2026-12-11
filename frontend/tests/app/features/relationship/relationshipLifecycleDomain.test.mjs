import assert from "node:assert/strict";
import test from "node:test";

import {
  canEndRomanticRelationship,
  canPauseProactiveContact,
  lifecycleImpactItems,
} from "../../../../app/features/relationship/relationshipLifecycleDomain.ts";


test("end-romantic availability follows either explicit intimacy authorization or romantic track", () => {
  assert.equal(canEndRomanticRelationship(null, false), false);
  assert.equal(canEndRomanticRelationship("friendship", false), false);
  assert.equal(canEndRomanticRelationship("romantic", false), true);
  assert.equal(canEndRomanticRelationship("friendship", true), true);
});


test("lifecycle impact copy is local, fixed, ordered and ignores unknown server text", () => {
  const items = lifecycleImpactItems("end_romantic", [
    { effect: "keep_proactive", title: "Bearer secret-marker", detail: "raw upstream marker" },
    { effect: "unknown_server_effect", title: "must-not-render", detail: "must-not-render" },
    { effect: "keep_history", title: "wrong title", detail: "wrong detail" },
    { effect: "return_to_companion" },
    { effect: "disable_intimacy" },
  ]);

  assert.deepEqual(items.map((item) => item.effect), [
    "keep_history",
    "return_to_companion",
    "disable_intimacy",
    "keep_proactive",
  ]);
  const serialized = JSON.stringify(items);
  assert.doesNotMatch(serialized, /secret-marker|upstream|must-not-render|wrong title|wrong detail/);
  assert.match(serialized, /保留全部历史/);
  assert.match(serialized, /回到普通陪伴/);
});


test("pause-proactive availability requires an explicitly loaded enabled preference", () => {
  assert.equal(canPauseProactiveContact(undefined), false);
  assert.equal(canPauseProactiveContact(null), false);
  assert.equal(canPauseProactiveContact(false), false);
  assert.equal(canPauseProactiveContact(true), true);
});


test("pause-proactive impact copy promises no relationship or history mutation", () => {
  const items = lifecycleImpactItems("pause_proactive", [
    { effect: "manual_chat_available", detail: "server text must not render" },
    { effect: "pause_proactive" },
    { effect: "keep_relationship" },
    { effect: "keep_history" },
    { effect: "return_to_companion" },
  ]);

  assert.deepEqual(items.map((item) => item.effect), [
    "keep_history",
    "keep_relationship",
    "pause_proactive",
    "manual_chat_available",
  ]);
  const serialized = JSON.stringify(items);
  assert.match(serialized, /关系保持不变/);
  assert.match(serialized, /仍可随时聊天/);
  assert.doesNotMatch(serialized, /server text|回到普通陪伴/);
});
