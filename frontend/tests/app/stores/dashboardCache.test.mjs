import assert from "node:assert/strict";
import test from "node:test";

import {
  DASHBOARD_CACHE_TTL_MS,
  dashboardCache,
  dashboardCacheKey,
} from "../../../app/stores/utils.ts";
import { useMemoryStore } from "../../../app/stores/memoryStore.ts";
import { memoryApi } from "../../../app/lib/api.ts";

test("dashboard cache isolates the same role across backend and authenticated session", () => {
  assert.equal(DASHBOARD_CACHE_TTL_MS, 10 * 60 * 1000);
  const scopeA = { backendPath: "https://api-a.example.com", sessionId: "session-a" };
  const scopeB = { backendPath: "https://api-b.example.com", sessionId: "session-a" };
  const scopeC = { backendPath: "https://api-a.example.com", sessionId: "session-b" };
  assert.equal(
    dashboardCacheKey(42, scopeA),
    "dashboard:https%3A%2F%2Fapi-a.example.com:session-a:42",
  );
  assert.notEqual(dashboardCacheKey(42, scopeA), dashboardCacheKey(42, scopeB));
  assert.notEqual(dashboardCacheKey(42, scopeA), dashboardCacheKey(42, scopeC));

  const payload = { short_term: [], long_term: [], diary: [] };
  dashboardCache.set(dashboardCacheKey(42, scopeA), payload, DASHBOARD_CACHE_TTL_MS);
  assert.equal(dashboardCache.get(dashboardCacheKey(42, scopeA)), payload);
  assert.equal(dashboardCache.get(dashboardCacheKey(42, scopeB)), undefined);
  assert.equal(dashboardCache.get(dashboardCacheKey(42, scopeC)), undefined);
  dashboardCache.invalidate(/^dashboard:/);
  assert.equal(dashboardCache.get(dashboardCacheKey(42, scopeA)), undefined);
});

test("the live dashboard cache expires and replaces entries", () => {
  const key = dashboardCacheKey(24, { backendPath: "https://api-a.example.com", sessionId: "session-a" });
  const first = { short_term: [], long_term: [], diary: [] };
  const second = { ...first, short_term: [{ id: 100 }] };
  dashboardCache.set(key, first, -1);
  assert.equal(dashboardCache.get(key), undefined);
  dashboardCache.set(key, first, DASHBOARD_CACHE_TTL_MS);
  dashboardCache.set(key, second, DASHBOARD_CACHE_TTL_MS);
  assert.equal(dashboardCache.get(key), second);
  dashboardCache.invalidate(key);
  assert.equal(dashboardCache.get(key), undefined);
});

test("memory dashboard invalidates its shared role cache", () => {
  const payload = { short_term: [], long_term: [], diary: [] };
  const key = dashboardCacheKey(7);

  dashboardCache.set(key, payload, DASHBOARD_CACHE_TTL_MS);
  useMemoryStore.getState().invalidateCache();
  assert.equal(dashboardCache.get(key), undefined);

});

test("a delayed memory action for role A cannot overwrite or reload the active role B dashboard", async () => {
  const originalState = useMemoryStore.getState();
  const originalForgetMemory = memoryApi.forgetMemory;
  const originalUpdateMemory = memoryApi.updateMemory;
  const originalSetMemoryAction = memoryApi.setMemoryAction;
  const roleA = 101;
  const roleB = 202;
  const dashboardB = {
    short_term: [{ id: 2021, content: "B 的短期事实" }],
    long_term: [],
    diary: [],
    persona: {},
    relationship_state: {},
    stats: { short_term_count: 1, long_term_count: 0, diary_count: 0 },
  };

  const scenarios = [
    {
      apiKey: "forgetMemory",
      invoke: (state) => state.forgetMemory(1001, roleA),
      result: { forgotten: true, id: 1001, role_id: roleA },
    },
    {
      apiKey: "updateMemory",
      invoke: (state) => state.updateMemory(1001, roleA, { content: "纠正后的 A 事实" }),
      result: { id: 1001, content: "纠正后的 A 事实" },
    },
    {
      apiKey: "setMemoryAction",
      invoke: (state) => state.setMemoryAction(1001, roleA, "mark_incorrect", true),
      result: { id: 1001, content: "A 的错误事实", metadata: { user_marked_incorrect: true } },
    },
  ];

  try {
    for (const scenario of scenarios) {
      dashboardCache.clear();
      const reloads = [];
      let resolveResponse;
      const response = new Promise((resolve) => {
        resolveResponse = resolve;
      });
      memoryApi[scenario.apiKey] = () => response;
      useMemoryStore.setState({
        ...originalState,
        dashboard: dashboardB,
        shortTerm: dashboardB.short_term,
        longTerm: [],
        diary: [],
        loadedRoleId: roleB,
        requestedRoleId: roleA,
        notice: "B 页面保持当前状态",
        loadDashboard: async (roleId) => {
          reloads.push(roleId);
        },
      }, true);

      const pendingAction = scenario.invoke(useMemoryStore.getState());
      useMemoryStore.setState({ requestedRoleId: roleB, loadedRoleId: roleB });
      resolveResponse(scenario.result);
      await pendingAction;

      const after = useMemoryStore.getState();
      assert.equal(after.requestedRoleId, roleB);
      assert.equal(after.dashboard, dashboardB);
      assert.deepEqual(after.shortTerm, dashboardB.short_term);
      assert.equal(after.notice, "B 页面保持当前状态");
      assert.deepEqual(reloads, []);
    }
  } finally {
    memoryApi.forgetMemory = originalForgetMemory;
    memoryApi.updateMemory = originalUpdateMemory;
    memoryApi.setMemoryAction = originalSetMemoryAction;
    dashboardCache.clear();
    useMemoryStore.setState(originalState, true);
  }
});
