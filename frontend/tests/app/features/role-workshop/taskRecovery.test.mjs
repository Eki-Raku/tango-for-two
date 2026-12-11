import assert from "node:assert/strict";
import test from "node:test";
import { createFreshDraft } from "../../../../app/features/role-workshop/draftStore.ts";
import { FIELD_ORDER } from "../../../../app/features/role-workshop/types.ts";
import { describeWorkshopFailure, insertRestoredWorkshopCandidates, recoverWorkshopDraft,
  recoveryConflictsWithDraft } from "../../../../app/features/role-workshop/taskRecovery.ts";

const profile = () => ({ candidates_by_field: Object.fromEntries(FIELD_ORDER.map(field => [field, [`设定 ${field}`]])),
  base_values: { valence: .5, arousal: .5, control: .5, trust: .5, distance: .5, boundary: .5 }, event_deltas: [] });
const recovery = (changes = {}) => ({ task_id: "failed-profile", kind: "profile", state: "failed",
  input: { name: "合成角色", sourceWork: "合成作品", immersion: true }, regenerate_field: null,
  source_profile_task_id: "original-profile", profile: null, memories: null, error_code: "WS-3006", skip_search: false, ...changes });

test("workshop details distinguish unavailable channels, unknown delivery and paid replies", () => {
  const failure = { official: true, error_code: "WS-3005" };
  const unavailable = describeWorkshopFailure({ ...failure, receipt: { stage: "provider_no_channel", http_status: 503, settled_credits: null } });
  assert.match(unavailable.reason, /模型服务线路/);
  assert.doesNotMatch(unavailable.reason, /上游|HTTP/);
  assert.equal(unavailable.billing, "费用尚未确认。");
  assert.equal(unavailable.unsettled, true);
  const paid = describeWorkshopFailure({ ...failure, receipt: { stage: "result_returned", http_status: 200, settled_credits: "0.99547500" } });
  assert.match(paid.reason, /模型已返回/);
  assert.equal(paid.billing, "本次已扣 0.99 credits。");
  const tinyPaid = describeWorkshopFailure({ ...failure, receipt: { stage: "result_returned", http_status: 200, settled_credits: "1E-5" } });
  assert.equal(tinyPaid.billing, "本次已扣不足 0.01 credits。");
  const sciZero = describeWorkshopFailure({ ...failure, receipt: { stage: "request_failed", http_status: 500, settled_credits: "0E-8" } });
  assert.equal(sciZero.billing, "确认本次未扣费。");
  assert.equal(describeWorkshopFailure({ ...failure, error_code: "WS-3010" }).unsettled, true);
  assert.equal(describeWorkshopFailure({ ...failure, error_code: "WS-3009" }).billing, "确认本次未扣费。");
  const pendingEntitlement = describeWorkshopFailure({ ...failure, receipt: {
    stage: "entitlement_sync_pending", http_status: null, settled_credits: "0",
  } });
  assert.match(pendingEntitlement.reason, /套餐权益尚未同步，模型请求未发出/);
  assert.equal(pendingEntitlement.billing, "确认本次未扣费。");
});

test("workshop receipt sign is independent of display precision and exponential notation", () => {
  for (let exponent = 0; exponent <= 100; exponent++) {
    for (const official of [true, false]) {
      const summary = amount => describeWorkshopFailure({ official, error_code: "WS-3011",
        receipt: { stage: "request_failed", http_status: 500, settled_credits: amount } });
      for (const negative of [`-1e-${exponent}`, exponent ? `-0.${"0".repeat(exponent - 1)}1` : "-1"]) {
        assert.equal(summary(negative).unsettled, official, negative);
        assert.equal(summary(negative).billing, official ? "费用尚未确认。" : "", negative);
      }
      assert.equal(summary(`-0e-${exponent}`).billing, "确认本次未扣费。");
      assert.equal(summary(`+1e-${exponent}`).unsettled, false);
      if (exponent > 2) assert.equal(summary(`1e-${exponent}`).billing, "本次已扣不足 0.01 credits。");
    }
  }
});

test("explicit recovery puts original candidates into the matching draft and preserves newer edits", () => {
  const pending = recovery({ kind: "memory", profile: profile(), can_restore_candidates: true });
  const draft = recoverWorkshopDraft(createFreshDraft(), pending);
  const returned = { ...pending, memories: { memory_candidates: [{ id: "original", content: "原候选" }], seed_tags: [] } };
  assert.equal(draft.stage, 2);
  const restored = insertRestoredWorkshopCandidates(draft, returned);
  assert.equal(restored.stage, 3);
  assert.equal(restored.step3Result.memoryCandidates[0].id, "original");
  assert.deepEqual(restored.step3.selectedMemoryIds, []);
  assert.equal(insertRestoredWorkshopCandidates(restored, returned), restored);
  draft.step2.selections.extra_rules.value = "新的本机编辑";
  assert.equal(insertRestoredWorkshopCandidates(draft, returned), draft);
});

test("failed first generation restores the actual inputs without treating failure as generated content", () => {
  const restored = recoverWorkshopDraft(createFreshDraft(), recovery());
  assert.equal(restored.name, "合成角色"); assert.equal(restored.sourceWork, "合成作品");
  assert.equal(restored.stage, 1); assert.equal(restored.activeTask, null); assert.equal(restored.step1Result, null);
});

test("failed field task returns to all four existing generated fields", () => {
  const restored = recoverWorkshopDraft(createFreshDraft(), recovery({ profile: profile(), regenerate_field: "extra_rules" }));
  assert.equal(restored.stage, 2); assert.equal(restored.activeTask, null);
  for (const field of FIELD_ORDER) assert.equal(restored.step2.selections[field].value, `设定 ${field}`);
  assert.equal(restored.step1Result.sourceProfileTaskId, "original-profile");
});

test("same-character local edits and selected memories survive opening an old failed task", () => {
  const existing = recoverWorkshopDraft(createFreshDraft(), recovery({ profile: profile() }));
  existing.stage = 3; existing.step2.selections.extra_rules = { value: "我手动修改的规则", summary: "手动修改" };
  existing.step3.selectedMemoryIds = ["manual-choice"];
  existing.step3Result = { memoryCandidates: [], seedTagsInitial: [], profileHash: "local-hash" };
  const restored = recoverWorkshopDraft(existing, recovery({ profile: profile(), regenerate_field: "extra_rules" }));
  assert.equal(restored.stage, 3); assert.equal(restored.step2.selections.extra_rules.value, "我手动修改的规则");
  assert.deepEqual(restored.step3.selectedMemoryIds, ["manual-choice"]);
  assert.equal(restored.step3Result.profileHash, "local-hash");
});

test("another character, intimacy mode, creation receipt or active task requires an explicit draft choice", () => {
  const existing = { ...createFreshDraft(), ...recovery().input };
  assert.equal(recoveryConflictsWithDraft(existing, recovery()), false);
  for (const changes of [{ name: "另一角色" }, { immersion: false }, { creationReceipt: { characterId: 42 } },
    { activeTask: { taskId: "newer-task" } }]) assert.equal(recoveryConflictsWithDraft({ ...existing, ...changes }, recovery()), true);
});

test("active field generation restores its task identity and intent without making a new generation", () => {
  const restored = recoverWorkshopDraft(createFreshDraft(), recovery({ profile: profile(), state: "running", regenerate_field: "extra_rules" }));
  assert.deepEqual(restored.activeTask, { taskId: "failed-profile", taskKind: "profile", intent: { kind: "field", field: "extra_rules" } });
});

test("completed memory task restores editable profile and candidates with no invented selected memories", () => {
  const restored = recoverWorkshopDraft(createFreshDraft(), recovery({ profile: profile(), kind: "memory", state: "succeeded",
    memories: { memory_candidates: [{ id: "one", content: "原作事实", display_title: "记忆", kind: "memory", tags: [], confidence: 1 }], seed_tags: ["原作"] } }));
  assert.equal(restored.stage, 3); assert.equal(restored.step3Result.memoryCandidates[0].id, "one");
  assert.deepEqual(restored.step3.selectedMemoryIds, []); assert.deepEqual(restored.step3.seedTags, ["原作"]);
});
