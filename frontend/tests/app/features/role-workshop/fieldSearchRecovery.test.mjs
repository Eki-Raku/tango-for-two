import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import { createFreshDraft, normalizeFieldOutcomes } from "../../../../app/features/role-workshop/draftStore.ts";
import { canApplyFieldRegeneration, captureFieldRegeneration } from "../../../../app/features/role-workshop/fieldRegenerationSnapshot.ts";
import { appendMemoryResult } from "../../../../app/features/role-workshop/appendMemoryResult.ts";
import { resolveWorkshopError } from "../../../../app/features/role-workshop/errorMessages.ts";
import { applyAction, initialFieldState } from "../../../../app/features/role-workshop/cursorReducer.ts";
import { computeQueryHash } from "../../../../app/features/role-workshop/hashUtils.ts";
import { FIELD_ORDER } from "../../../../app/features/role-workshop/types.ts";
import { FIELD_LABELS } from "../../../../app/features/role-workshop/constants.ts";
import { emptyStep3State } from "../../../../app/features/role-workshop/workshopDraftReset.ts";
import { projectWorkshopProfile } from "../../../../app/features/role-workshop/workshopProfileResult.ts";
import { normalizeProfileWarnings, replaceFieldWarnings } from "../../../../app/features/role-workshop/profileWarnings.ts";

function load(path, dependencies) {
  const compiled = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)(name => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`);
    return dependencies[name];
  }, exports);
  return exports;
}

const primitive = name => Object.assign(() => null, { displayName: name });
const card = load("../../../../app/features/role-workshop/stages/Step2FieldCard.tsx", {
  "react/jsx-runtime": jsx,
  "~/components/ui/t2-label": { T2Label: primitive("label") },
  "~/components/ui/t2-button": { T2Button: primitive("button") },
  "~/components/ui/textarea": { Textarea: primitive("textarea") },
  "../constants": { FIELD_LABELS },
  "../components/WorkshopIcon": { default: primitive("icon") },
  "../errorMessages": { resolveWorkshopError },
}).default;

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement(node)) return [];
  return [node, ...nodes(node.props.children)];
}

function failure(state, code = "WS-3006") {
  let draft = createFreshDraft();
  draft.name = "合成角色"; draft.sourceWork = "合成作品"; draft.stage = 2;
  const candidates = Object.fromEntries(FIELD_ORDER.map(field => [field, [`原文 ${field}`]]));
  draft.step2 = initialFieldState(candidates);
  draft.step1Result = { candidatesByField: candidates, summariesByField: {}, fieldOutcomes: normalizeFieldOutcomes(candidates),
    queryHash: "fixture", sourceProfileTaskId: "original-profile", roleNameEn: "", baseValues: {}, eventDeltas: [] };
  draft.step3.selectedMemoryIds = ["existing-choice"];
  const snapshot = captureFieldRegeneration(draft, "extra_rules");
  const intent = { kind: "field", field: "extra_rules", snapshot };
  draft.activeTask = { taskId: "field-attempt", taskKind: "profile", intent };
  const effects = [], errors = [], resets = [];
  const outcome = { state: "failed", reason_code: code, reason_message: "旧人工验证提示：可以跳过检索", retryable: true };
  const task = { isTerminal: true, state: { localCancelRequested: false }, reset: () => resets.push(true),
    envelope: { task_id: "field-attempt", state,
      ...(state === "failed" ? { error: { error_code: code, error_message: outcome.reason_message } }
        : { result: { status: "ok", data: { field: "extra_rules", value: "", placeholder: true, field_outcome: outcome,
          regeneration_revision: snapshot.revision } } }) } };
  const module = load("../../../../app/features/role-workshop/hooks/useWorkshopTaskOutcome.ts", {
    react: { useEffect: effect => effects.push(effect) },
    "../fieldRegenerationSnapshot": { canApplyFieldRegeneration }, "../appendMemoryResult": { appendMemoryResult },
    "../draftStore": { normalizeFieldOutcomes }, "../errorMessages": { resolveWorkshopError },
    "../cursorReducer": { initialFieldState }, "../hashUtils": { computeQueryHash },
    "../workshopDraftReset": { emptyStep3State }, "../workshopProfileResult": { projectWorkshopProfile }, "../types": { FIELD_ORDER },
    "../profileWarnings": { normalizeProfileWarnings, replaceFieldWarnings },
  });
  module.useWorkshopTaskOutcome({ task, draftRef: { current: draft }, intentRef: { current: intent },
    setDraft: next => { draft = next; }, setError: error => errors.push(error), setPendingIntent() {} });
  effects.forEach(effect => effect());
  return { draft, errors, resets, outcome };
}

for (const state of ["failed", "succeeded"]) test(`field ${state} envelope preserves original and offers reachable manual editing`, () => {
  const f = failure(state);
  assert.equal(f.draft.stage, 2);
  assert.equal(f.draft.activeTask, null);
  assert.equal(f.draft.step2.selections.extra_rules.value, "原文 extra_rules");
  assert.deepEqual(f.draft.step3.selectedMemoryIds, ["existing-choice"]);
  assert.match(f.errors[0].message, /手动填写/);
  assert.doesNotMatch(f.errors[0].message, /跳过检索/);
  const rendered = nodes(card({ field: "extra_rules", value: f.draft.step2.selections.extra_rules.value,
    outcome: f.outcome, busy: false, onRegenerate() { throw new Error("must not auto regenerate"); },
    onChange(value) { f.draft.step2 = applyAction(f.draft.step2, f.draft.step1Result.candidatesByField,
      { type: "MANUAL_EDIT", field: "extra_rules", value }); } }));
  const area = rendered.find(node => node.type.displayName === "textarea");
  assert.equal(area.props.disabled, false);
  area.props.onChange({ target: { value: "手动补充规则" } });
  assert.equal(f.draft.step2.selections.extra_rules.value, "手动补充规则");
  assert.equal(f.draft.step2.selections.background.value, "原文 background");
});

for (const code of ["WS-3006", "WS-3001", "WS-3007"]) test(`empty field ${code} status uses the same reachable field context`, () => {
  const elements = nodes(card({ field: "extra_rules", value: "", busy: false,
    outcome: { state: "failed", reason_code: code, reason_message: "旧提示：跳过检索继续", retryable: true },
    onChange() {}, onRegenerate() { throw new Error("must not auto regenerate"); } }));
  const text = elements.find(node => node.props.role === "status").props.children;
  assert.equal(text, resolveWorkshopError({ error_code: code }, true).message);
  assert.doesNotMatch(text, /跳过检索/);
  assert.equal(elements.find(node => node.type.displayName === "textarea").props.placeholder, "填写额外规则");
});

test("a failed field renders one status, retains independent warnings and keeps retry reachable", () => {
  let retried = 0;
  const warnings = [{ code: "WS-3004", message: "生成失败，请稍后再试" },
    { code: "WS-3005", message: "以下字段内容不足，已留空位供补充：世界设定" },
    { code: "LLM_NOTE", message: "资料中的年代有冲突，请核对" }];
  const before = structuredClone(warnings);
  const elements = nodes(card({ field: "world_setting", value: "", busy: false, warnings,
    outcome: { state: "failed", reason_code: "WS-3004", reason_message: warnings[0].message, retryable: true },
    onChange() {}, onRegenerate() { retried++; } }));
  assert.deepEqual(elements.filter(node => node.props.role === "status").map(node => node.props.children), ["生成失败，请稍后再试"]);
  assert.deepEqual(elements.filter(node => node.type === "li").map(node => node.props.children), [warnings[2].message]);
  assert.equal(elements.find(node => node.type.displayName === "textarea").props.placeholder, "填写世界设定");
  elements.find(node => node.props["aria-label"] === "重新生成世界设定").props.onClick();
  assert.equal(retried, 1);
  assert.deepEqual(warnings, before, "stored diagnostics remain intact");
});
