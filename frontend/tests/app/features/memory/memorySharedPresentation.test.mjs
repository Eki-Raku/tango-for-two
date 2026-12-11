import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import ts from "typescript";
import { findFunctionSource, parseTypeScriptSource } from "../../../helpers/typescriptSourceContracts.mjs";

const page = readFileSync(new URL("../../../../app/pages/Memory/Memory.tsx", import.meta.url), "utf8");
const detail = readFileSync(new URL("../../../../app/features/memory/MemoryDetailSheet.tsx", import.meta.url), "utf8");
const controllerPath = "../../../../app/features/memory/useMemoryGraphCanvasController.ts";
const controller = readFileSync(new URL(controllerPath, import.meta.url), "utf8");

test("shared memory shows a status badge while the scope switch remains available for local memory", () => {
  const [, sharedScope, localScope] = page.match(/\{dashboard\?\.shared\s*\?\s*\(([^]*?)\)\s*:\s*\(([^]*?)<\/fieldset>\s*\)\s*\}/) ?? [];
  assert.ok(sharedScope && localScope, "expected the scope control to branch on shared mode");
  assert.match(sharedScope, /className="memory-scope-badge"\s+role="status"/);
  assert.match(sharedScope, /dashboard\.memory_view\?\.current_count/);
  assert.doesNotMatch(sharedScope, /memory-scope-switch|<button\b|<T2Button\b|type="radio"/);
  assert.match(localScope, /<fieldset className="memory-scope-switch">/);
  assert.match(localScope, /type="radio"/);
  assert.match(localScope, /value: "current"/);
  assert.match(localScope, /value: "history"/);
});

test("memory scope selection and rendering use the current view for shared memory", () => {
  assert.match(page, /const effectiveView = dashboard\?\.shared\s*\?\s*"current"\s*:\s*view;/);
  assert.match(page, /data-selected=\{effectiveView === value \?/);
  assert.match(page, /checked=\{effectiveView === value\}/);
  assert.match(page, /effectiveView === "current" && dashboard\?\.memory_view\?\.has_more/);
  assert.match(page, /data-memory-view=\{effectiveView\}/);
  assert.match(page, /effectiveView === "history"\s*\?\s*\(\s*<MemoryHistoryPanel\b/);
});

test("shared corrections send only the expected revision and edited content", async () => {
  const updateSelected = findFunctionSource(parseTypeScriptSource(controllerPath, controller), "updateSelected");
  const source = ts.transpileModule(`const ${updateSelected};\nupdateSelected;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const update = new Script(source);
  const content = "更正后的记忆正文";
  const selectedNode = {
    id: 7,
    record: { metadata: { shared: true }, current_revision_id: "latest", summary: "原始摘要", content: "原始正文" },
  };

  for (const snapshot of [{ revision: "editing-start" }, null]) {
    const writes = [];
    const save = update.runInNewContext({
      readOnly: false,
      selectedNode,
      busyAction: null,
      contentDraft: content,
      summaryDraft: "未提交的摘要",
      tagsDraft: "未提交的标签",
      importanceDraft: 65,
      editingSnapshotRef: { current: snapshot },
      selectedOperationIdRef: { current: 1 },
      selectedNodeIdRef: { current: 7 },
      setBusyAction() {},
      setEditing() {},
      async onUpdate(id, payload) { writes.push({ id, payload: { ...payload } }); },
    });
    await save();
    assert.deepEqual(writes, [{
      id: 7,
      payload: { expected_revision_id: snapshot ? "editing-start" : "latest", content },
    }]);
  }
});

test("shared detail shows fact kind, role date, creation time and correction status", () => {
  assert.match(detail, /const shared = selectedNode\?\.record\.metadata\?\.shared === true;/);
  assert.match(detail, /const factKind = selectedNode\?\.record\.metadata\?\.fact_kind;/);
  assert.match(detail, /chat: "对话记忆", life: "生活经历", seed: "初始记忆"/);
  assert.match(detail, /typeof factKind === "string" \? factKindLabels\[factKind\] : undefined/);
  assert.match(detail, /const localDay = typeof selectedNode\?\.record\.metadata\?\.local_day === "string"\s*\? selectedNode\.record\.metadata\.local_day/);
  assert.match(detail, /const isCorrected = selectedNode\?\.record\.presentation\?\.correction_authority_active === true;/);
  const sharedDetail = detail.match(/\{shared\s*\?\s*\(([^]*?)\)\s*:\s*<>/)?.[1];
  assert.ok(sharedDetail, "expected a shared metadata section");
  assert.match(sharedDetail, /\{factKindLabel\}/);
  assert.match(sharedDetail, /角色日期 \{localDay\}/);
  assert.match(sharedDetail, /记录于 \{formatDate\(selectedNode\.record\.created_at, displayTimezone\)\}/);
  assert.match(sharedDetail, /\{isCorrected\s*\?\s*\([^]*?已按你的更正更新/);
});

test("tags, 65% importance and all four switches appear only in the local detail branch", () => {
  const localDetail = detail.match(/\{shared\s*\?\s*\([^]*?\)\s*:\s*(<>[^]*?<\/>)\s*\}/)?.[1];
  assert.ok(localDetail, "expected a local-only detail section");
  assert.match(localDetail, /selectedNode\.tags\.map\(/);
  const importance = localDetail.match(/重要性 \{([^{}]+)\}%/)?.[1];
  assert.ok(importance, "expected the local importance percentage to come from the record");
  const evaluateImportance = new Script(importance);
  assert.equal(`${evaluateImportance.runInNewContext({ selectedNode: { importance: 0.65 } })}%`, "65%");
  assert.equal(`${evaluateImportance.runInNewContext({ selectedNode: { importance: 0.426 } })}%`, "43%");
  assert.deepEqual(Array.from(localDetail.matchAll(/<T2Switch\s+aria-label="([^"]+)"/g), ([, label]) => label), [
    "重要事实", "内容不正确", "主动联系引用", "使用这条记忆",
  ]);
  assert.doesNotMatch(detail.replace(localDetail, ""), /<T2Switch\b|selectedNode\.tags\.map\(|重要性 \{[^{}]+\}%/);

  const localEditor = detail.match(/\{!shared\s*&&\s*(<>[^]*?<\/>)\s*\}/)?.[1];
  assert.ok(localEditor, "expected a local-only tag and importance editor");
  assert.match(localEditor, /aria-label="记忆标签"/);
  assert.match(localEditor, /aria-label="记忆重要性"/);
  assert.doesNotMatch(detail.replace(localEditor, ""), /aria-label="记忆(?:标签|重要性)"/);
});
