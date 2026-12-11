import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as polling from "../../../../app/features/role-workshop/taskPolling.ts";
import * as reducer from "../../../../app/features/role-workshop/useWorkshopTaskReducer.ts";
import { createFreshDraft, normalizeFieldOutcomes } from "../../../../app/features/role-workshop/draftStore.ts";
import { canApplyFieldRegeneration } from "../../../../app/features/role-workshop/fieldRegenerationSnapshot.ts";
import { appendMemoryResult } from "../../../../app/features/role-workshop/appendMemoryResult.ts";
import { resolveWorkshopError } from "../../../../app/features/role-workshop/errorMessages.ts";
import { initialFieldState } from "../../../../app/features/role-workshop/cursorReducer.ts";
import { computeQueryHash } from "../../../../app/features/role-workshop/hashUtils.ts";
import { FIELD_ORDER } from "../../../../app/features/role-workshop/types.ts";
import { emptyStep3State } from "../../../../app/features/role-workshop/workshopDraftReset.ts";
import { projectWorkshopProfile } from "../../../../app/features/role-workshop/workshopProfileResult.ts";

const pending = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const env = (id = "task-a", state = "running") => ({ task_id: id, kind: "profile", state, phase: "fan_out", shards: [], warnings: [], elapsed_ms: 0, result: null, error: null });

function load(file, dependencies, extra = {}) {
  const source = readFileSync(new URL(`../../../../app/features/role-workshop/${file}`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", ...Object.keys(extra), code)(name => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`);
    const dependency = dependencies[name];
    return typeof dependency === "function" ? dependency() : dependency;
  }, exports, ...Object.values(extra));
  return exports;
}

function fixture(cancelTask, input = {}) {
  const slots = [], effects = [], queued = [], timers = new Map();
  let cursor = 0, dirty = false, live = true, timerId = 0, view;
  let options = { scopeKey: "draft-a" };
  const same = (a, b) => a?.length === b?.length && a.every((v, i) => Object.is(v, b[i]));
  const state = initial => {
    const i = cursor++; slots[i] ??= { value: initial };
    return [slots[i].value, next => { if (!live) return; slots[i].value = typeof next === "function" ? next(slots[i].value) : next; dirty = true; }];
  };
  const react = {
    useState: state,
    useReducer: (reduce, initial) => { const [value, set] = state(initial); return [value, action => set(old => reduce(old, action))]; },
    useRef: value => slots[cursor++] ??= { current: value },
    useCallback: (fn, deps) => { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: fn, deps }; return slots[i].value; },
    useEffect: (fn, deps) => { const i = cursor++; if (!effects[i] || !same(effects[i].deps, deps)) queued.push(() => { effects[i]?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; }); },
  };
  let id = "task-a";
  const api = {
    startProfileTask: async () => ({ status: "ok", data: env(id) }),
    startMemoryTask: async () => ({ status: "ok", data: { ...env(id), kind: "memory" } }),
    getTask: async taskId => ({ status: "ok", data: env(taskId) }), cancelTask, ...input,
  };
  const module = load("hooks/useWorkshopTask.ts", { react, "../taskPolling": polling, "../useWorkshopTaskReducer": reducer }, {
    document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    setTimeout: fn => { const key = ++timerId; timers.set(key, fn); return key; }, clearTimeout: key => timers.delete(key),
  });
  const render = () => { cursor = 0; dirty = false; view = module.useWorkshopTask(api, options); queued.splice(0).forEach(fn => fn()); return view; };
  const settle = async () => { for (let i = 0; i < 24; i++) { await Promise.resolve(); if (dirty) render(); } return view; };
  render();
  return { api, view: () => view, settle,
    start: async next => { id = next || id; await view.startProfile({ name: "合成角色", sourceWork: "合成作品", immersion: true }); return settle(); },
    scope: async scopeKey => { options = { scopeKey }; render(); return settle(); },
    tick: () => { const [key, fn] = timers.entries().next().value; timers.delete(key); return fn(); },
    unmount: () => { effects.forEach(effect => effect?.cleanup?.()); live = false; },
  };
}

function outcome(task, draftRef, intentRef) {
  const effects = [];
  const module = load("hooks/useWorkshopTaskOutcome.ts", {
    react: { useEffect: fn => effects.push(fn) }, "../fieldRegenerationSnapshot": { canApplyFieldRegeneration },
    "../appendMemoryResult": { appendMemoryResult }, "../draftStore": { normalizeFieldOutcomes },
    "../profileWarnings": () => load("profileWarnings.ts", {}),
    "../errorMessages": { resolveWorkshopError }, "../cursorReducer": { initialFieldState },
    "../hashUtils": { computeQueryHash }, "../workshopDraftReset": { emptyStep3State }, "../workshopProfileResult": { projectWorkshopProfile }, "../types": { FIELD_ORDER },
  });
  module.useWorkshopTaskOutcome({ task, draftRef, intentRef, setDraft: next => { draftRef.current = next; },
    setPendingIntent: next => { intentRef.current = next; }, setError: error => { throw new Error(JSON.stringify(error)); } });
  effects.forEach(fn => fn());
}

test("cancel error envelopes return an unconfirmed receipt without claiming cancellation", async () => {
  const result = await polling.sendCancel({ cancelTask: async () => ({ status: "error", error_code: "WS-9000" }) }, "task-a", () => {});
  assert.equal(result.status, "unconfirmed");
});

test("immediate stop waiting preserves manual draft and an unconfirmed background receipt", async () => {
  const cancel = pending(), latePoll = pending();
  const f = fixture(() => cancel.promise, { getTask: () => latePoll.promise });
  await f.start(); const poll = f.tick();
  const intent = { kind: "profile", input: { name: "合成角色", sourceWork: "合成作品", immersion: true } };
  const draft = { ...createFreshDraft(), name: "手工保留姓名", activeTask: { taskId: "task-a", taskKind: "profile", intent } };
  const draftRef = { current: draft }, intentRef = { current: intent };
  const request = f.view().cancel(); await f.settle();
  outcome(f.view(), draftRef, intentRef); await f.settle();
  assert.equal(draftRef.current.activeTask, null); assert.equal(intentRef.current, null);
  assert.equal(f.view().cancelReceipt.status, "pending");
  cancel.reject(new Error("synthetic transport failure")); await request; await f.settle();
  assert.equal(f.view().cancelReceipt.status, "unconfirmed");
  latePoll.resolve({ status: "ok", data: { ...env("task-a", "succeeded"), result: { status: "ok", data: { candidates_by_field: { background: ["迟到结果"] } } } } });
  await poll; await f.settle(); outcome(f.view(), draftRef, intentRef);
  assert.deepEqual(draftRef.current, { ...draft, activeTask: null });
  assert.equal(f.view().envelope, null);
  f.unmount();
});

for (const serverState of ["running", "succeeded", "failed", "cancelling", "cancelled"]) test(`same-render cancel preserves draft and receipt when poll returns ${serverState}`, async () => {
  const cancel = pending(), latePoll = pending();
  const f = fixture(() => cancel.promise, { getTask: () => latePoll.promise });
  await f.start(); const poll = f.tick();
  const intent = { kind: "profile", input: { name: "合成角色", sourceWork: "合成作品", immersion: true } };
  const draft = { ...createFreshDraft(), name: "保留手工稿", activeTask: { taskId: "task-a", taskKind: "profile", intent } };
  const draftRef = { current: draft }, intentRef = { current: intent };
  const request = f.view().cancel();
  const candidates = Object.fromEntries(FIELD_ORDER.map(field => [field, ["不应采用的迟到正文"]]));
  latePoll.resolve({ status: "ok", data: { ...env("task-a", serverState), result: { status: "ok", data: { candidates_by_field: candidates } } } });
  await poll; await f.settle(); outcome(f.view(), draftRef, intentRef);
  assert.deepEqual(draftRef.current, { ...draft, activeTask: null });
  await f.settle();
  assert.equal(intentRef.current, null);
  assert.equal(f.view().envelope, null);
  assert.equal(f.view().cancelReceipt.status, "pending");
  cancel.reject(new Error("synthetic failure")); await request; await f.settle(); f.unmount();
});

for (const boundary of ["new task", "same task resume", "explicit reset", "new draft", "dismiss receipt", "unmount"]) {
  test(`late cancel failure cannot cross ${boundary}`, async () => {
    const cancel = pending(); const f = fixture(() => cancel.promise); await f.start();
    const request = f.view().cancel(); await f.settle();
    f.view().reset({ preserveCancelReceipt: true }); await f.settle();
    if (boundary === "new task") await f.start("task-b");
    if (boundary === "same task resume") { await f.view().resume("task-a", "profile"); await f.settle(); }
    if (boundary === "explicit reset") { f.view().reset(); await f.settle(); }
    if (boundary === "new draft") await f.scope("draft-b");
    if (boundary === "dismiss receipt") { f.view().dismissCancelReceipt(); await f.settle(); }
    if (boundary === "unmount") f.unmount();
    const before = f.view().cancelReceipt;
    cancel.reject(new Error("synthetic late failure")); await request; await f.settle();
    assert.equal(f.view().cancelReceipt, before);
    if (boundary !== "unmount") assert.equal(f.view().cancelReceipt, null);
    f.unmount();
  });
}

test("a receipt for another task does not discard the current task result", () => {
  const intent = { kind: "profile", input: { name: "当前角色", sourceWork: "当前作品", immersion: true } };
  const draftRef = { current: { ...createFreshDraft(), activeTask: { taskId: "task-b", taskKind: "profile", intent } } };
  const intentRef = { current: intent };
  const candidates = Object.fromEntries(FIELD_ORDER.map(field => [field, ["当前任务正文"]]));
  outcome({ isTerminal: true, state: { localCancelRequested: false }, cancelReceipt: { taskId: "task-a", status: "unconfirmed" },
    envelope: { ...env("task-b", "succeeded"), result: { status: "ok", data: { candidates_by_field: candidates } } }, reset() {} }, draftRef, intentRef);
  assert.equal(draftRef.current.name, "当前角色");
  assert.equal(draftRef.current.step2.selections.background.value, "当前任务正文");
});

for (const [serverState, expected] of [["cancelling", "accepted"], ["cancelled", "cancelled"], ["succeeded", "finished"], ["failed", "finished"], ["running", "unconfirmed"]]) {
  test(`cancel receipt distinguishes backend ${serverState}`, async () => {
    const result = await polling.sendCancel({ cancelTask: async () => ({ status: "ok", data: env("task-a", serverState) }) }, "task-a", () => {});
    assert.equal(result.status, expected);
  });
}

test("failed skip restores retry without restarting the task, and ignores failures after reset", async () => {
  const search = () => ({ status: "ok", data: { ...env(), phase: "search" } });
  let calls = 0, late;
  const f = fixture(async () => ({ status: "ok", data: env() }), {
    startProfileTask: async () => search(),
    skipSearch: async () => {
      calls++;
      if (calls === 1) return { status: "error", error_code: "WS-9000" };
      if (calls === 2) throw new Error("合成断网");
      return late.promise;
    },
  });
  await f.start();
  assert.equal(f.view().skipSearchEnabled, true);
  assert.match(await f.view().skipSearch(), /未确认/); await f.settle();
  assert.equal(f.view().skipSearchEnabled, true);
  assert.equal(f.view().state.taskId, "task-a");
  assert.equal(await f.view().skipSearch(), "合成断网"); await f.settle();
  assert.equal(f.view().skipSearchEnabled, true);
  late = pending();
  const request = f.view().skipSearch(); await f.settle();
  assert.equal(f.view().skipSearchEnabled, false);
  f.view().reset(); await f.settle();
  late.reject(new Error("迟到失败"));
  assert.equal(await request, null); await f.settle();
  assert.equal(f.view().state.taskId, null);
  f.unmount();
});
