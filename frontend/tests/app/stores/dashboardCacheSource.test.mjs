import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const readSource = relative => readFileSync(new URL(relative, import.meta.url), "utf8");
const memory = readSource("../../../app/stores/memoryStore.ts");
const diary = readSource("../../../app/stores/diaryStore.ts");

test("memory dashboard retains scoped cache while diary reads its requested dates directly", () => {
  assert.match(memory, /dashboardCacheKey\(roleId\)/);
  assert.match(memory, /dashboardCache\.get<MemoryDashboard>\(cacheKey\)/);
  assert.match(memory, /dashboardCache\.set\(cacheKey, data, DASHBOARD_CACHE_TTL_MS\)/);
  assert.match(memory, /dashboardCache\.invalidate\(\/\^dashboard:\/\)/);
  assert.match(diary, /fetchDiaryReader/);
  assert.match(diary, /currentMemoryScopeKey\(roleId\)/);
  assert.doesNotMatch(diary, /fetchDashboard|dashboardCache\.(get|set)|new CacheManager/);
});

test("same-scope refresh keeps existing content and fences stale responses", () => {
  assert.match(memory, /resolvePageLoadStart\(sameLoadedScope \? get\(\)\.loadedRoleId : null, roleId\)/);
  assert.match(memory, /refreshing: loadStart\.refreshing/);
  assert.match(diary, /refreshing: sameScope && Boolean\(get\(\)\.reader\)/);
  assert.match(diary, /!controller\.signal\.aborted/);
  assert.match(diary, /currentMemoryScopeKey\(roleId\) === scope/);
});
