import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../../../../app/features/memory/MemoryHistoryPanel.tsx", import.meta.url), "utf8");
const tree = ts.createSourceFile("history.tsx", source, ts.ScriptTarget.Latest, true);
let callback;
let undoCallback;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === "load") callback = node.initializer.arguments[0];
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === "undoControl") undoCallback = node.initializer;
  ts.forEachChild(node, visit);
}
visit(tree);
assert.ok(callback);
const compiled = ts.transpileModule(`(${callback.getText(tree)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const undoCompiled = ts.transpileModule(`(${undoCallback.getText(tree)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const deferred = () => { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function harness() {
  const queue = [];
  const actions = [];
  const changes = { page: null, error: "", loading: false, offset: 0, busyId: null };
  const context = vm.createContext({ roleId: 44, requestId: { current: 0 }, activeRole: { current: 44 },
    memoryApi: { fetchHistory: (_role, offset) => { const pending = { ...deferred(), offset }; queue.push(pending); return pending.promise; } },
    offset: 0, currentOffset: { current: 0 }, activeControl: { current: null }, readOnly: false,
    reversibleHistoryAction: () => ({ action: "mark_incorrect" }),
    onSetMemoryAction: () => { const pending = deferred(); actions.push(pending); return pending.promise; },
    setBusyId: value => { changes.busyId = value; },
    setPage: value => { changes.page = value; }, setError: value => { changes.error = value; },
    setLoading: value => { changes.loading = value; }, setOffset: value => { changes.offset = value; },
    errorUserMessage: (_failure, fallback) => fallback,
  });
  context.goToPage = value => { context.currentOffset.current = value; changes.offset = value; };
  context.load = new vm.Script(compiled).runInContext(context);
  return { queue, actions, changes, context, load: context.load, undo: new vm.Script(undoCompiled).runInContext(context) };
}
const page = (title, total = 1, offset = 0) => ({ items: [{ title }], history_count: total, limit: 50, offset });

test("a history response from the previous role cannot populate the new role", async () => {
  const h = harness(); const running = h.load(0);
  h.context.activeRole.current = 45;
  h.queue[0].resolve(page("old role")); await running;
  assert.equal(h.changes.page, null);
});

test("a newer page response wins even if an earlier request finishes last", async () => {
  const h = harness(); const first = h.load(0); h.context.goToPage(50); const second = h.load(50);
  h.queue[1].resolve(page("second", 100, 50)); await second;
  h.queue[0].resolve(page("first")); await first;
  assert.equal(h.changes.page.items[0].title, "second");
  assert.equal(h.changes.loading, false);
});

test("unmounted or changed scope cannot show a stale error", async () => {
  const h = harness(); const running = h.load(0);
  h.context.requestId.current += 1; h.context.activeRole.current = 0;
  h.queue[0].reject(new Error("old request")); await running;
  assert.equal(h.changes.error, "");
});

test("history shrinks after an existing control and returns to the last valid page", async () => {
  const h = harness(); h.context.goToPage(100); const running = h.load(100);
  h.queue[0].resolve({ items: [], history_count: 51, limit: 50, offset: 100 }); await running;
  assert.equal(h.changes.offset, 50);
  assert.equal(h.changes.page, null);
});


test("undo completion refreshes the current page after the user paginates", async () => {
  const h = harness(); const undoing = h.undo({ id: 7 });
  h.context.goToPage(50);
  const next = h.load(50); h.queue[0].resolve(page("second page", 100, 50)); await next;
  h.actions[0].resolve();
  await new Promise(resolve => setImmediate(resolve));
  const refreshedOffset = h.queue[1].offset;
  h.queue[1].resolve(page("refreshed page", 100, refreshedOffset)); await undoing;
  assert.equal(refreshedOffset, 50);
  assert.equal(h.changes.offset, 50);
  assert.equal(h.changes.page.offset, 50);
});


test("page change rejects an earlier success before the next page effect starts", async () => {
  const h = harness(); const running = h.load(0);
  h.context.goToPage(50); h.queue[0].resolve(page("old page", 100, 0)); await running;
  assert.equal(h.changes.page, null);
});

test("mismatched server offset reports failure rather than pairing old items with a new page number", async () => {
  const h = harness(); h.context.goToPage(50); const running = h.load(50);
  h.queue[0].resolve(page("wrong server page", 100, 0)); await running;
  assert.equal(h.changes.page, null); assert.ok(h.changes.error);
});

test("duplicate undo clicks launch one operation and one current-page refresh", async () => {
  const h = harness(); const first = h.undo({ id: 7 }); const duplicate = h.undo({ id: 7 });
  assert.equal(h.actions.length, 1);
  h.actions[0].resolve(); await new Promise(resolve => setImmediate(resolve));
  h.queue[0].resolve(page("updated", 100, 0)); await Promise.all([first, duplicate]);
  assert.equal(h.queue.length, 1); assert.equal(h.changes.busyId, null);
});

test("failed undo after world unmount cannot set the next world's error or refresh it", async () => {
  const h = harness(); const changing = h.undo({ id: 7 });
  h.context.requestId.current += 1; h.context.activeRole.current = 0;
  h.actions[0].reject(new Error("old world failed")); await changing;
  assert.equal(h.changes.error, ""); assert.equal(h.queue.length, 0);
});

test("rapid page changes discard late errors while keeping the final page response", async () => {
  const h = harness(); const first = h.load(0);
  h.context.goToPage(50); const second = h.load(50);
  h.context.goToPage(100); const third = h.load(100);
  h.queue[2].resolve(page("third", 150, 100)); await third;
  h.queue[0].reject(new Error("old error")); h.queue[1].resolve(page("second", 150, 50));
  await Promise.all([first, second]);
  assert.equal(h.changes.page.offset, 100); assert.equal(h.changes.offset, 100); assert.equal(h.changes.error, "");
});
