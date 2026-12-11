import assert from "node:assert/strict";
import test from "node:test";
import { appendMemoryResult } from "../../../../app/features/role-workshop/appendMemoryResult.ts";
import { createFreshDraft } from "../../../../app/features/role-workshop/draftStore.ts";
import { computeProfileHash } from "../../../../app/features/role-workshop/hashUtils.ts";
import { profileFromDraft } from "../../../../app/features/role-workshop/workshopCreatePayload.ts";

const memory = id => ({ id, display_title: id, content: `我记得${id}的独立经历。`, kind: "memory", tags: [], confidence: .8 });
function sample() {
  const draft = createFreshDraft();
  draft.stage = 3;
  draft.step3Result = { memoryCandidates: [memory("edited")], seedTagsInitial: [], profileHash: computeProfileHash(profileFromDraft(draft)) };
  draft.step3.selectedMemoryIds = ["edited"];
  draft.step3.seedTags = ["用户新标签"];
  const intent = { kind: "memory-append", creationToken: draft.creationToken, profileHash: draft.step3Result.profileHash };
  return { draft, intent, data: { memory_candidates: [memory("new")], seed_tags: ["ignored"] } };
}
test("append keeps current edits, selection and tags; generated memory is not selected", () => {
  const { draft, intent, data } = sample();
  const next = appendMemoryResult(draft, intent, data);
  assert.deepEqual(next.step3Result.memoryCandidates.map(m => m.id), ["edited", "new"]);
  assert.equal(next.step3, draft.step3);
  assert.equal(next.step3Result.lastGeneratedMemoryId, "new");
  assert.equal(appendMemoryResult(next, intent, data), next);
});
test("late results never cross stage, draft token, profile revision or single-result boundary", () => {
  const { draft, intent, data } = sample();
  for (const changed of [{ ...draft, stage: 2 }, { ...draft, creationToken: "different" }, { ...draft, step3Result: null },
    { ...draft, step3Result: { ...draft.step3Result, profileHash: "changed" } }]) assert.equal(appendMemoryResult(changed, intent, data), changed);
  draft.step2.selections.background.value = "new revision";
  assert.equal(appendMemoryResult(draft, intent, data), draft);
  const fresh = sample();
  assert.equal(appendMemoryResult(fresh.draft, fresh.intent, { memory_candidates: [], seed_tags: [] }), fresh.draft);
  assert.equal(appendMemoryResult(fresh.draft, fresh.intent, { memory_candidates: [memory("edited")], seed_tags: [] }), fresh.draft);
});

test("malformed or empty single result never appends a success card", () => {
  const { draft, intent } = sample();
  for (const data of [{}, { memory_candidates: null }, { memory_candidates: [null] },
    { memory_candidates: [{ ...memory("new"), content: "  " }] }, { memory_candidates: [{ ...memory("new"), id: "" }] }]) {
    assert.equal(appendMemoryResult(draft, intent, data), draft);
  }
});
