import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { isSystemMemoryTag, mergeMemoryTagEdits } from "../../../../app/features/memory/memoryTagPresentation.ts";

// Execute the production effect and its Effect Event against the latest selection state.
const source = readFileSync(new URL("../../../../app/features/memory/useMemoryGraphCanvasController.ts", import.meta.url), "utf8");
const tree = ts.createSourceFile("controller.ts", source, ts.ScriptTarget.Latest, true);
let syncDraft;
let effect;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === "syncDraftFromSelection"
    && node.initializer && ts.isCallExpression(node.initializer)
    && node.initializer.expression.getText(tree) === "useEffectEvent") syncDraft = node.initializer.arguments[0];
  if (ts.isCallExpression(node) && node.expression.getText(tree) === "useEffect"
    && node.arguments[0]?.getText(tree).includes("syncDraftFromSelection()")) effect = node;
  ts.forEachChild(node, visit);
}
visit(tree);
assert.ok(syncDraft, "production draft synchronization must exist");
assert.ok(effect?.arguments[1], "production effect must schedule draft synchronization");
const compile = (node) => ts.transpileModule(`(${node.getText(tree)})`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
function harness(node) {
  const drafts = {};
  const context = vm.createContext({ selectedNode: node, editing: false, detailOpen: false, isSystemMemoryTag,
    editingSnapshotRef: { current: null },
    setEditing: (value) => { context.editing = value; },
    setDetailOpen: (value) => { context.detailOpen = value; },
    setSummaryDraft: (value) => { drafts.summary = value; },
    setContentDraft: (value) => { drafts.content = value; },
    setTagsDraft: (value) => { drafts.tags = value; },
    setImportanceDraft: (value) => { drafts.importance = value; },
  });
  context.syncDraftFromSelection = new vm.Script(compile(syncDraft)).runInContext(context);
  const initialize = new vm.Script(compile(effect.arguments[0])).runInContext(context);
  const dependencies = new vm.Script(compile(effect.arguments[1]));
  let previous;
  const render = () => {
    const current = dependencies.runInContext(context);
    if (!previous || current.some((value, index) => !Object.is(value, previous[index]))) initialize();
    previous = current;
  };
  render();
  return { drafts, context, render };
}
const saved = () => ({ id: 7, label: "已保存标题", tags: ["原标签"], importance: 0.45,
  record: { current_revision_id: "revision-a", title: "旧别名", summary: "已保存标题", content: "当前持久正文", tags: ["原标签"], importance: 0.45 } });
const persisted = { summary: "已保存标题", content: "当前持久正文", tags: "原标签", importance: 45 };

test("cancel then reopen restores all persisted edit fields", () => {
  const h = harness(saved());
  h.context.editing = true; h.render();
  Object.assign(h.drafts, { summary: "取消标题", content: "取消草稿", tags: "取消标签", importance: 90 });
  h.render();
  assert.equal(h.drafts.content, "取消草稿", "typing must not trigger a reset");
  h.context.editing = false; h.render();
  h.context.editing = true; h.render();
  assert.deepEqual(h.drafts, persisted);
  assert.equal(h.context.selectedNode.record.content, "当前持久正文");
});

test("failed save with editing still open preserves retry input", () => {
  const h = harness(saved());
  h.context.editing = true; h.render();
  h.drafts.content = "等待重试的正文";
  h.render();
  assert.equal(h.drafts.content, "等待重试的正文");
});

test("background refresh preserves the editing draft and its original revision", () => {
  const h = harness(saved());
  h.context.editing = true; h.render();
  h.drafts.content = "我的未保存修改";
  h.context.selectedNode = { ...saved(), record: { ...saved().record, current_revision_id: "revision-b", content: "另一个窗口保存的正文" } };
  h.render();
  assert.equal(h.drafts.content, "我的未保存修改");
  assert.equal(h.context.editingSnapshotRef.current.revision, "revision-a");
});

test("save forwards full long content and the draft revision, keeping draft open on conflict", async () => {
  let update;
  function findUpdate(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === "updateSelected") update = node.initializer;
    ts.forEachChild(node, findUpdate);
  }
  findUpdate(tree);
  assert.ok(update);
  const content = "完整记忆".repeat(2500);
  const writes = [];
  const context = vm.createContext({ readOnly: false, selectedNode: saved(), contentDraft: content, summaryDraft: "已保存标题", tagsDraft: "",
    importanceDraft: 45, busyAction: null, editingSnapshotRef: { current: { id: 7, revision: "revision-original" } },
    selectedOperationIdRef: { current: 1 }, selectedNodeIdRef: { current: 7 },
    mergeMemoryTagEdits, splitTags: () => [], setBusyAction() {}, setEditing: () => assert.fail("conflict must preserve editor"),
    onUpdate: async (id, payload) => { writes.push({ id, payload }); throw new Error("conflict"); },
  });
  const save = new vm.Script(compile(update)).runInContext(context);
  await save();
  assert.equal(writes[0].payload.content, content);
  assert.equal(writes[0].payload.expected_revision_id, "revision-original");
  const view = readFileSync(new URL("../../../../app/features/memory/MemoryDetailSheet.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(view, /maxLength=\{8000\}/);
});

test("readonly memory refuses all write callbacks", async () => {
  const actions = [];
  function findActions(node) {
    if (ts.isVariableDeclaration(node) && ["updateSelected", "forgetSelected", "setMemoryActionSelected"].includes(node.name.getText(tree))) actions.push(node.initializer);
    ts.forEachChild(node, findActions);
  }
  findActions(tree);
  assert.equal(actions.length, 3);
  const context = vm.createContext({ readOnly: true, selectedNode: saved(), busyAction: null,
    onUpdate: () => assert.fail("readonly update"), onForget: () => assert.fail("readonly forget"),
    onSetMemoryAction: () => assert.fail("readonly control"),
  });
  for (const action of actions) await new vm.Script(compile(action)).runInContext(context)("mark_important", true);
});

test("reopen reads a new persisted correction rather than cancelled local input", () => {
  const h = harness(saved());
  h.context.editing = true; h.render(); h.drafts.content = "取消草稿";
  h.context.editing = false; h.render();
  h.context.selectedNode = { ...saved(), record: { ...saved().record, content: "最新持久纠正" } };
  h.context.editing = true; h.render();
  assert.equal(h.drafts.content, "最新持久纠正");
});

test("closing selection exits editing and reopening seeds the saved record", () => {
  const h = harness(saved());
  h.context.detailOpen = true;
  h.context.editing = true; h.render(); h.drafts.content = "关闭前草稿";
  h.context.selectedNode = null; h.render();
  assert.equal(h.context.editing, false);
  assert.equal(h.context.detailOpen, false);
  h.context.selectedNode = saved(); h.render();
  assert.deepEqual(h.drafts, persisted);
});
