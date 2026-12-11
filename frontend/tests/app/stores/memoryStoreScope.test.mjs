import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { create } from "zustand";
import { CacheManager, RequestDeduplicator } from "../../../app/stores/utils.ts";
import { resolvePageLoadStart } from "../../../app/stores/pageLoadState.ts";

const sourceUrl = new URL("../../../app/stores/memoryStore.ts", import.meta.url);
const source = readFileSync(sourceUrl, "utf8").replace("import.meta.env.DEV", "false");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const deferred = () => { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const dashboard = (content) => ({ short_term: [{ id: 1, content }], long_term: [], diary: [],
  memory_view: { current_count: 1, history_count: 2, has_more: false, as_of: 100 }, stats: { short_term_count: 1, long_term_count: 0, diary_count: 0 } });

function harness() {
  const queue = [];
  const scope = { owner: "owner-a", world: "world-a", session: "session-a", backend: "backend-a" };
  const cache = new CacheManager();
  const api = { fetchDashboard: () => { const pending = deferred(); queue.push(pending); return pending.promise; } };
  const modules = {
    "zustand": { create }, "zustand/middleware": { devtools: value => value },
    "~/lib/api": { memoryApi: api }, "~/lib/api-error": { errorUserMessage: (_error, fallback) => fallback },
    "./authStore": { useAuthStore: { getState: () => ({ user: { user_id: scope.owner } }) } },
    "./chatStore": { useChatStore: { getState: () => ({ conversationScopeByRoleId: { 44: { lineageId: scope.world } } }) } },
    "./utils": { CacheManager, RequestDeduplicator, dashboardCache: cache, DASHBOARD_CACHE_TTL_MS: 60_000,
      dashboardCacheKey: role => `dashboard:${scope.backend}:${scope.session}:${role}` },
    "./pageLoadState": { resolvePageLoadStart },
  };
  const exports = {};
  new vm.Script(compiled, { filename: "memoryStore.ts" }).runInNewContext({ exports, console, Date,
    require: name => { assert.ok(modules[name], name); return modules[name]; },
  });
  return { scope, api, cache, queue, store: exports.useMemoryStore };
}

async function seed(h) {
  const initial = h.store.getState().loadDashboard(44);
  h.queue[0].resolve(dashboard("world-a body")); await initial;
}

test("failed same-role world switch clears previous world body and counts", async () => {
  const h = harness(); await seed(h);
  h.scope.world = "world-b";
  h.store.getState().invalidateCache();
  const next = h.store.getState().loadDashboard(44);
  h.queue[1].reject(new Error("new world failed")); await next;
  assert.equal(h.store.getState().dashboard, null);
  assert.equal(h.store.getState().shortTerm.length, 0);
  assert.equal(h.store.getState().longTerm.length, 0);
  assert.equal(h.store.getState().diary.length, 0);
  assert.ok(h.store.getState().error);
});

test("late old-world success is discarded before another load starts", async () => {
  const h = harness(); const running = h.store.getState().loadDashboard(44);
  h.scope.world = "world-b";
  h.queue[0].resolve(dashboard("wrong world")); await running;
  assert.equal(h.store.getState().dashboard, null);
});

test("late old-account failure cannot replace the new account state", async () => {
  const h = harness(); const running = h.store.getState().loadDashboard(44);
  h.scope.owner = "owner-b"; h.scope.session = "session-b";
  h.queue[0].reject(new Error("wrong owner")); await running;
  assert.equal(h.store.getState().error, null);
});

test("world change isolates cached raw dashboards without a manual invalidation", async () => {
  const h = harness(); await seed(h); h.scope.world = "world-b";
  const next = h.store.getState().loadDashboard(44);
  assert.equal(h.queue.length, 2);
  h.queue[1].resolve(dashboard("world-b body")); await next;
  assert.equal(h.store.getState().shortTerm[0].content, "world-b body");
});

test("latest repeated response wins and failed same-world refresh keeps its own snapshot", async () => {
  const h = harness();
  const first = h.store.getState().loadDashboard(44); const second = h.store.getState().loadDashboard(44);
  h.queue[1].resolve(dashboard("latest")); await second;
  h.queue[0].resolve(dashboard("stale")); await first;
  assert.equal(h.store.getState().shortTerm[0].content, "latest");
  h.store.getState().invalidateCache();
  const refresh = h.store.getState().loadDashboard(44);
  h.queue[2].reject(new Error("same scope refresh failed")); await refresh;
  assert.equal(h.store.getState().shortTerm[0].content, "latest");
  assert.ok(h.store.getState().error);
});

test("late control success after a world switch does not rewrite or reload the new world", async () => {
  const h = harness(); await seed(h);
  const operation = deferred(); h.api.setMemoryAction = () => operation.promise;
  const changing = h.store.getState().setMemoryAction(1, 44, "mark_incorrect", false);
  h.scope.world = "world-b"; h.store.getState().invalidateCache();
  const next = h.store.getState().loadDashboard(44);
  h.queue[1].resolve(dashboard("world-b body")); await next;
  h.api.fetchDashboard = () => { h.queue.push({}); return Promise.resolve(dashboard("world-b body")); };
  operation.resolve({ id: 1, content: "old world's control result" }); await changing;
  assert.equal(h.store.getState().shortTerm[0].content, "world-b body");
  assert.equal(h.queue.length, 2);
});


test("account, authenticated session and backend changes each clear a failed new-scope read", async () => {
  for (const field of ["owner", "session", "backend"]) {
    const h = harness(); await seed(h); h.scope[field] += "-new";
    const next = h.store.getState().loadDashboard(44);
    assert.equal(h.store.getState().dashboard, null, field);
    h.queue[1].reject(new Error("new scope unavailable")); await next;
    assert.equal(h.store.getState().dashboard, null, field);
  }
});

test("undo incorrectness only removes the marker and does not supply a new TTL", async () => {
  const h = harness(); await seed(h); const calls = [];
  h.api.setMemoryAction = async (...args) => { calls.push(args); return { id: 1, expires_at: 90, metadata: { user_marked_incorrect: false } }; };
  h.api.fetchDashboard = async () => ({ ...dashboard("unused"), short_term: [], memory_view: { current_count: 0, history_count: 3 } });
  await h.store.getState().setMemoryAction(1, 44, "mark_incorrect", false);
  assert.deepEqual(calls, [[1, 44, "mark_incorrect", false]]);
  assert.equal(h.store.getState().notice, "已撤销不正确标记。");
  assert.equal(h.store.getState().shortTerm.length, 0);
});


test("rapid A to B to C world switches keep C despite an older success and failure", async () => {
  const h = harness(); const first = h.store.getState().loadDashboard(44);
  h.scope.world = "world-b"; const second = h.store.getState().loadDashboard(44);
  h.scope.world = "world-c"; const third = h.store.getState().loadDashboard(44);
  h.queue[2].resolve(dashboard("world-c body")); await third;
  h.queue[0].resolve(dashboard("world-a late")); h.queue[1].reject(new Error("world-b late"));
  await Promise.all([first, second]);
  assert.equal(h.store.getState().shortTerm[0].content, "world-c body");
  assert.equal(h.store.getState().dashboard.memory_view.current_count, 1);
  assert.equal(h.store.getState().error, null);
});
