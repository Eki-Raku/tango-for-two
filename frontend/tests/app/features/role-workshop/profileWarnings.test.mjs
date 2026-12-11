import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createFreshDraft, loadDraft, normalizeFieldOutcomes, saveDraft } from "../../../../app/features/role-workshop/draftStore.ts";
import { initialFieldState } from "../../../../app/features/role-workshop/cursorReducer.ts";
import { FIELD_ORDER } from "../../../../app/features/role-workshop/types.ts";
import { computeQueryHash } from "../../../../app/features/role-workshop/hashUtils.ts";
import { canApplyFieldRegeneration, captureFieldRegeneration } from "../../../../app/features/role-workshop/fieldRegenerationSnapshot.ts";
import { appendMemoryResult } from "../../../../app/features/role-workshop/appendMemoryResult.ts";
import { resolveWorkshopError } from "../../../../app/features/role-workshop/errorMessages.ts";
import { emptyStep3State } from "../../../../app/features/role-workshop/workshopDraftReset.ts";
import { projectWorkshopProfile } from "../../../../app/features/role-workshop/workshopProfileResult.ts";
import { normalizeProfileWarnings, replaceFieldWarnings } from "../../../../app/features/role-workshop/profileWarnings.ts";
import { recoverWorkshopDraft } from "../../../../app/features/role-workshop/taskRecovery.ts";

const warning = (shard, message) => ({ code: "LLM_NOTE", message, ...(shard ? { shard } : {}) });
const candidates = Object.fromEntries(FIELD_ORDER.map(field => [field, [`合成设定-${field}`]]));
const profile = { candidates_by_field: candidates, summaries_by_field: candidates, base_values: {}, event_deltas: [] };

function consume(draft, intent, data, warnings = [], state = "succeeded") {
  const effects = [];
  const source = readFileSync(new URL("../../../../app/features/role-workshop/hooks/useWorkshopTaskOutcome.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const dependencies = {
    react: { useEffect: effect => effects.push(effect) },
    "../fieldRegenerationSnapshot": { canApplyFieldRegeneration }, "../appendMemoryResult": { appendMemoryResult },
    "../draftStore": { normalizeFieldOutcomes }, "../errorMessages": { resolveWorkshopError },
    "../cursorReducer": { initialFieldState }, "../hashUtils": { computeQueryHash },
    "../workshopDraftReset": { emptyStep3State }, "../workshopProfileResult": { projectWorkshopProfile }, "../types": { FIELD_ORDER },
    "../profileWarnings": { normalizeProfileWarnings, replaceFieldWarnings },
  };
  const exports = {};
  new Function("require", "exports", compiled)(name => { assert.ok(name in dependencies, name); return dependencies[name]; }, exports);
  draft.activeTask = { taskId: "synthetic-task", taskKind: "profile", intent };
  exports.useWorkshopTaskOutcome({ draftRef: { current: draft }, intentRef: { current: intent }, setDraft: next => { draft = next; },
    setError() {}, setPendingIntent() {}, task: { isTerminal: true, state: { localCancelRequested: false }, reset() {},
      envelope: { task_id: "synthetic-task", state, warnings, result: { status: "ok", data } } } });
  effects.forEach(effect => effect());
  return draft;
}

function generatedDraft(warnings) {
  return consume(createFreshDraft(), { kind: "profile", input: { name: "合成角色", sourceWork: "合成作品", immersion: true } }, profile, warnings);
}

test("completed profile warnings survive terminal consumption and a persisted draft reload", () => {
  const warnings = [warning("background", "出生地资料不足，保留未知。"), warning("personality", "情绪曲线使用默认值。")];
  const draft = generatedDraft(warnings);
  assert.deepEqual(draft.step1Result.warnings, warnings);
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  saveDraft(storage, draft, "synthetic-account");
  assert.deepEqual(loadDraft(storage, "synthetic-account").step1Result.warnings, warnings);
});

test("successful field regeneration updates only that field's warning and leaves other values intact", () => {
  const previous = [warning("background", "背景待核"), warning("extra_rules", "旧规则待核"), warning(null, "共用资料提示")];
  const draft = generatedDraft(previous), snapshot = captureFieldRegeneration(draft, "extra_rules");
  const next = consume(draft, { kind: "field", field: "extra_rules", snapshot }, {
    field: "extra_rules", value: "新的合成规则", summary: "合成规则", placeholder: false,
    regeneration_revision: snapshot.revision, field_outcome: { state: "succeeded", reason_code: "", reason_message: "", retryable: false },
  }, [warning("extra_rules", "新规则资料仍有版本冲突。")]);
  assert.deepEqual(next.step1Result.warnings, [previous[0], previous[2], warning("extra_rules", "新规则资料仍有版本冲突。")]);
  assert.equal(next.step2.selections.background.value, draft.step2.selections.background.value);
  assert.equal(next.step2.selections.extra_rules.value, "新的合成规则");
});

test("failed or stale field results keep prior warnings together with the original values", () => {
  const draft = generatedDraft([warning("extra_rules", "原资料待核")]);
  const snapshot = captureFieldRegeneration(draft, "extra_rules");
  for (const data of [{ value: "", placeholder: true }, { value: "迟到规则", regeneration_revision: "stale" }]) {
    const next = consume(draft, { kind: "field", field: "extra_rules", snapshot }, data, [warning("extra_rules", "不能应用的提示")]);
    assert.deepEqual(next.step1Result.warnings, draft.step1Result.warnings);
    assert.equal(next.step2.selections.extra_rules.value, draft.step2.selections.extra_rules.value);
  }
});

test("recovery carries profile warnings without replacing same-draft local warnings", () => {
  const warnings = [warning("world_setting", "世界设定只保留已确认地点。")];
  const recovery = { task_id: "recovered", kind: "profile", state: "succeeded", input: { name: "合成角色", sourceWork: "合成作品", immersion: true },
    regenerate_field: null, source_profile_task_id: "recovered", profile: { ...profile, warnings }, memories: null, error_code: "", skip_search: false };
  const fresh = recoverWorkshopDraft(createFreshDraft(), recovery);
  assert.deepEqual(fresh.step1Result.warnings, warnings);
  const local = generatedDraft([warning("background", "本机生成的资料提示")]);
  assert.deepEqual(recoverWorkshopDraft(local, recovery).step1Result.warnings, local.step1Result.warnings);
});

test("cancelled field generation preserves warnings, original value, and other field selections", () => {
  const draft = generatedDraft([warning("extra_rules", "原资料待核")]);
  const next = consume(draft, { kind: "field", field: "extra_rules" }, { value: "取消结果" }, [warning("extra_rules", "取消提示")], "cancelled");
  assert.deepEqual(next.step1Result.warnings, draft.step1Result.warnings);
  assert.deepEqual(next.step2.selections, draft.step2.selections);
  assert.equal(next.activeTask, null);
});

test("warnings normalize legacy drafts, deduplicate entries, and clear a resolved field only", () => {
  const background = warning("background", "背景待核");
  assert.deepEqual(normalizeProfileWarnings([null, {}, { message: " " }, background, background]), [background]);
  assert.deepEqual(replaceFieldWarnings([background, warning("extra_rules", "旧规则待核")], [], "extra_rules"), [background]);
  const global = warning(null, "共用资料提示");
  assert.deepEqual(replaceFieldWarnings([global, background], [global, warning(null, "新共用提示")], "extra_rules"), [global, background, warning(null, "新共用提示")]);
});

test("profile completion and task-center recovery use their own receipts and summary defaults", () => {
  const input = { name: "合成角色", sourceWork: "合成作品", immersion: true };
  const response = { ...profile, summaries_by_field: { background: ["合成摘要"] },
    warnings: [warning("background", "任务中心回执")], sticker_references: [{ url: "https://synthetic.invalid/sticker.png" }] };
  const live = consume(createFreshDraft(), { kind: "profile", input }, response, [warning("background", "任务完成回执")]);
  const recovered = recoverWorkshopDraft(createFreshDraft(), {
    kind: "profile", state: "succeeded", task_id: "recovery", source_profile_task_id: "source",
    input, profile: response, memories: null, regenerate_field: null, error_code: "", skip_search: false,
  });
  assert.deepEqual(live.step2, recovered.step2);
  assert.equal(live.step1Result.warnings[0].message, "任务完成回执");
  assert.equal(recovered.step1Result.warnings[0].message, "任务中心回执");
  assert.equal(live.step1Result.sourceProfileTaskId, "synthetic-task");
  assert.equal(recovered.step1Result.sourceProfileTaskId, "source");
  assert.deepEqual(live.step1Result.summariesByField.extra_rules, []);
  assert.equal(Object.hasOwn(recovered.step1Result.summariesByField, "extra_rules"), false);
  assert.deepEqual(live.step1Result.stickerReferences, response.sticker_references);
  assert.equal(Object.hasOwn(recovered.step1Result, "stickerReferences"), false);
});
