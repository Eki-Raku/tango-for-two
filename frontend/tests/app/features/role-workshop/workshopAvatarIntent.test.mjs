import assert from "node:assert/strict";
import test from "node:test";
import { roleApi } from "../../../../app/lib/api.ts";
import { confirmCreatedRole } from "../../../../app/features/role-workshop/api.ts";
import { ApiError } from "../../../../app/lib/api-error.ts";
import { buildWorkshopCreatePayload } from "../../../../app/features/role-workshop/workshopCreatePayload.ts";
import { createFreshDraft } from "../../../../app/features/role-workshop/draftStore.ts";

test("local creation receipts distinguish deleted roles from transient read failures", async () => {
  const original = roleApi.fetchDetail;
  try {
    roleApi.fetchDetail = async () => { throw new ApiError({ errorCode: "COMMON-9001", httpStatus: 404, userMessage: "资源不存在" }); };
    await assert.rejects(confirmCreatedRole(42), error => error.errorCode === "COMMON-9007");
    const transient = new ApiError({ errorCode: "COMMON-9004", httpStatus: 503, userMessage: "暂时无法读取" });
    roleApi.fetchDetail = async () => { throw transient; };
    await assert.rejects(confirmCreatedRole(42), error => error === transient);
    roleApi.fetchDetail = async id => ({ role_id: id });
    await confirmCreatedRole(42);
  } finally { roleApi.fetchDetail = original; }
});

test("modern create sends optional generation intent alongside identity", () => {
  const draft = createFreshDraft();
  draft.step1Result = { baseValues: {}, eventDeltas: [], stickerReferences: [] };
  draft.step3Result = { memoryCandidates: [] };
  assert.equal(buildWorkshopCreatePayload(draft).generate_avatar, true);
  draft.step3.generateAvatar = false;
  assert.equal(buildWorkshopCreatePayload(draft).generate_avatar, false);
});


test("workshop registration transfers only the final checked memories", () => {
  const draft = createFreshDraft();
  draft.step1Result = { baseValues: {}, eventDeltas: [] };
  const first = { id: "one", content: "首行\n次行" };
  const notSelected = { id: "two", content: "从未勾选" };
  const third = { id: "three", content: "第三条" };
  draft.step3Result = { memoryCandidates: [first, notSelected, third] };
  draft.step3.selectedMemoryIds = ["three", "one"];
  assert.deepEqual(buildWorkshopCreatePayload(draft).selected_memories, [first, third]);
  draft.step3.selectedMemoryIds = [];
  assert.deepEqual(buildWorkshopCreatePayload(draft).selected_memories, []);
});
