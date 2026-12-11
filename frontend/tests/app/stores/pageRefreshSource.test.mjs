import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readChatStoreSource } from "../../helpers/chatStoreSourceForTests.mjs";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const diaryStoreSource = readSourceFamily(new URL("../../../app/stores/diaryStore.ts", import.meta.url), "utf8");
const memoryStoreSource = readSourceFamily(new URL("../../../app/stores/memoryStore.ts", import.meta.url), "utf8");
const chatStoreSource = readChatStoreSource();
const roleStoreSource = readSourceFamily(new URL("../../../app/stores/roleStore.ts", import.meta.url), "utf8");
const diaryPageSource = readSourceFamily(new URL("../../../app/pages/Diary/Diary.tsx", import.meta.url), "utf8");
const memoryPageSource = readSourceFamily(new URL("../../../app/pages/Memory/Memory.tsx", import.meta.url), "utf8");
const chatPageSource = readSourceFamily(new URL("../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const rolesPageSource = readSourceFamily(new URL("../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");

test("diary store distinguishes initial loading from same-role refresh", () => {
  assert.match(diaryStoreSource, /loadedRoleId: number \| null/);
  assert.match(diaryStoreSource, /requestedRoleId: number \| null/);
  assert.match(diaryStoreSource, /refreshing: boolean/);
  assert.match(diaryStoreSource, /get\(\)\.loadedScopeKey === scope/);
  assert.match(diaryStoreSource, /loadedRoleId: roleId/);
  assert.match(diaryStoreSource, /refreshing: false/);
  assert.match(diaryStoreSource, /reader: null, selectedDate: ""/);
  assert.match(diaryStoreSource, /get\(\)\.requestedScopeKey === scope/);
});

test("memory store distinguishes initial loading from same-role refresh", () => {
  assert.match(memoryStoreSource, /loadedRoleId: number \| null/);
  assert.match(memoryStoreSource, /requestedRoleId: number \| null/);
  assert.match(memoryStoreSource, /refreshing: boolean/);
  assert.match(memoryStoreSource, /resolvePageLoadStart/);
  assert.match(memoryStoreSource, /loadedRoleId: roleId/);
  assert.match(memoryStoreSource, /refreshing: false/);
  assert.match(memoryStoreSource, /dashboard: null/);
  assert.match(memoryStoreSource, /get\(\)\.requestedScopeKey !== cacheKey/);
  assert.match(memoryStoreSource, /currentMemoryScopeKey\(roleId\) !== cacheKey/);
});

test("chat store distinguishes initial loading from same-role refresh", () => {
  assert.match(chatStoreSource, /loadedRoleId: number \| null/);
  assert.match(chatStoreSource, /requestedRoleId: number \| null/);
  assert.match(chatStoreSource, /refreshing: boolean/);
  assert.match(chatStoreSource, /loadedRoleId: roleId/);
  assert.match(chatStoreSource, /refreshing: false/);
  assert.match(chatStoreSource, /get\(\)\.requestedRoleId !== roleId/);
  assert.match(chatStoreSource, /selectChatRefreshing/);
});

test("role store refreshes cached data without full loading flash", () => {
  assert.match(roleStoreSource, /refreshing: boolean/);
  assert.match(roleStoreSource, /loadedRoleId: number \| null/);
  assert.match(roleStoreSource, /requestedRoleId: number \| null/);
  assert.match(roleStoreSource, /const hasCachedRoles = cached/);
  assert.match(roleStoreSource, /loading: !hasCachedRoles/);
  assert.match(roleStoreSource, /refreshing: hasCachedRoles/);
  assert.match(roleStoreSource, /refreshing: false/);
  assert.match(roleStoreSource, /get\(\)\.requestedRoleId !== roleId/);
  assert.match(roleStoreSource, /selectRoleRefreshing/);
});

test("pages reserve full loading visuals for initial loads", () => {
  assert.match(diaryPageSource, /selectDiaryLoading/);
  assert.doesNotMatch(diaryPageSource, /selectDiaryRefreshing/);
  assert.match(memoryPageSource, /selectMemoryLoading/);
  assert.doesNotMatch(memoryPageSource, /selectMemoryRefreshing/);
  assert.match(chatPageSource, /selectIsBooting/);
  assert.match(chatPageSource, /selectChatRefreshing/);
  assert.match(rolesPageSource, /selectRoleLoading/);
  assert.match(rolesPageSource, /selectRoleRefreshing/);
});

test("page data probes report lifecycle stages without memory content", () => {

  assert.match(memoryStoreSource, /\[t2-page-data\]/);
  assert.doesNotMatch(diaryStoreSource, /console\.debug\([^\n]*(content|diaries)/);
  assert.doesNotMatch(memoryStoreSource, /console\.debug\([^\n]*(content|shortTerm|longTerm)/);
});
