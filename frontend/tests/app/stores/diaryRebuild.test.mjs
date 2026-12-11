import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { T2DiaryCalendar } from "../../../app/components/ui/t2-diary-calendar.tsx";
import { useDiaryStore } from "../../../app/stores/diaryStore.ts";
import { memoryApi } from "../../../app/lib/api.ts";
import { currentMemoryScopeKey } from "../../../app/stores/memoryStore.ts";
import { useChatStore } from "../../../app/stores/chatStore.ts";
import { useAuthStore } from "../../../app/stores/authStore.ts";

const original = { fetchDiaryReader: memoryApi.fetchDiaryReader, generateDiary: memoryApi.generateDiary };
const day = "2026-10-05";
const context = { local_date: "2026-10-06", timezone_name: "Asia/Shanghai",
  invalidated_dates: [{ date: day, reason: "source_corrected" }] };
const reader = (entry = null, diary_context = context, extra = {}) => ({
  role_id: 7, lineage_id: "test-world", month: "2026-10", selected_date: day,
  selected_entry: entry, entry_dates: entry ? [day] : [], latest_date: entry ? day : null, diary_context, ...extra,
});
function reset(role = 7) {
  useDiaryStore.getState().invalidateCache();
  const scope = currentMemoryScopeKey(role);
  useDiaryStore.setState({ reader: reader(null, context, {role_id: role}), selectedDate: day,
    monthAnchor: new Date("2026-10-01T12:00:00"), loadedScopeKey: scope, requestedScopeKey: scope,
    loadedRoleId: role, requestedRoleId: role, loading: false, refreshing: false,
    generating: false, error: null, notice: "" });
}
test.afterEach(() => Object.assign(memoryApi, original));

test("calendar today modifier uses the supplied role date", () => {
  const html = renderToStaticMarkup(React.createElement(T2DiaryCalendar, {
    entryDateKeys: [], selectedDate: day, todayDateKey: "2026-10-06",
    month: new Date("2026-10-01T12:00:00"), onMonthChange() {}, onSelectDate() {},
  }));
  assert.match(html, /data-day="2026-10-06"[^>]*data-today="true"/);
  assert.doesNotMatch(html, /data-day="2026-10-05"[^>]*data-today="true"/);
});

test("the actual diary API helper preserves explicit target date and existing backend argument", () => {
  const source = readFileSync(new URL("../../../app/lib/api/memory.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const calls = [];
  const sandbox = { exports: {}, require: () => ({ request: (path, options) => { calls.push({ path, options }); } }) };
  vm.runInNewContext(js, sandbox);
  sandbox.exports.memoryApi.generateDiary(7, "测试伙伴", false, "/synthetic-backend", day);
  assert.equal(calls[0].path, "/memory/generate-diary");
  assert.equal(calls[0].options.backendPath, "/synthetic-backend");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].options.body)), {
    role_id: 7, companion_name: "测试伙伴", force: false, target_date: day,
  });
});

test("explicit enhanced rebuild passes consent and remains on the selected day", async () => {
  reset();
  const calls = [];
  memoryApi.generateDiary = async (...args) => {
    calls.push(args);
    return { status: "skipped", reason: "pending_receipt" };
  };
  memoryApi.fetchDiaryReader = async () => reader();
  await useDiaryStore.getState().generateDiary(7, "测试伙伴", day, { force: true, enhanced: true });
  assert.deepEqual(calls, [[7, "测试伙伴", true, undefined, day, true]]);
  assert.equal(useDiaryStore.getState().selectedDate, day);
  assert.match(useDiaryStore.getState().notice, /核对上一次/);
});

test("initial selection and month follow role date even when device is on the previous day", async () => {
  reset();
  useDiaryStore.setState({ selectedDate: "", loadedScopeKey: null, reader: null });
  memoryApi.fetchDiaryReader = async (_, options) => {
    assert.equal(options.date, undefined);
    return reader(null, context, {selected_date: "2026-10-06"});
  };
  await useDiaryStore.getState().loadDiaries(7);
  assert.equal(useDiaryStore.getState().selectedDate, "2026-10-06");
  assert.equal(useDiaryStore.getState().monthAnchor.getMonth(), 9);
});

test("explicit rebuild sends selected historical date with force false, deduplicates clicks, and preserves selection", async () => {
  reset();
  let resolve;
  const calls = [];
  memoryApi.generateDiary = (...args) => { calls.push(args); return new Promise(r => { resolve = r; }); };
  memoryApi.fetchDiaryReader = async () => reader({ id: 1, content: "合成新版" }, { ...context, invalidated_dates: [] });
  const pending = useDiaryStore.getState().generateDiary(7, "测试伙伴", day);
  assert.equal(useDiaryStore.getState().generating, true);
  await useDiaryStore.getState().generateDiary(7, "测试伙伴", day);
  assert.deepEqual(calls, [[7, "测试伙伴", false, undefined, day, false]]);
  resolve({ status: "completed", date: day });
  await pending;
  const state = useDiaryStore.getState();
  assert.equal(state.selectedDate, day);
  assert.equal(state.reader.selected_entry.content, "合成新版");
  assert.equal(state.generating, false);
  assert.match(state.notice, /已重新整理 2026-10-05/);
});

test("an active or future day has no rebuild request", async () => {
  reset();
  let calls = 0;
  memoryApi.generateDiary = async () => { calls++; };
  await useDiaryStore.getState().generateDiary(7, "测试伙伴", "2026-10-04");
  await useDiaryStore.getState().generateDiary(7, "测试伙伴", "2026-10-07");
  assert.equal(calls, 0);
});

test("insufficient sources, busy lease, source changes and model error keep honest retryable state", async () => {
  for (const [reason, message] of [
    ["insufficient_history", /2026-10-05 当前可用的记录不足/],
    ["timeline_work_busy", /本次未完成/],
    ["source_corrected_during_generation", /本次内容未保存/],
    ["source_changed_or_suppressed", /本次内容未保存/],
    ["synthetic_model_error", /尚未重新整理完成/],
  ]) {
    reset();
    memoryApi.generateDiary = async () => ({ status: "skipped", reason });
    memoryApi.fetchDiaryReader = async () => reader();
    await useDiaryStore.getState().generateDiary(7, "测试伙伴", day);
    const state = useDiaryStore.getState();
    assert.equal(state.generating, false);
    assert.deepEqual(state.reader.diary_context.invalidated_dates, context.invalidated_dates);
    assert.match(state.notice, message);
    assert.doesNotMatch(state.notice, /已重新整理|今天/);
  }
});

test("a delayed rebuild cannot overwrite or reload the newly selected role", async () => {
  reset();
  let resolve;
  memoryApi.generateDiary = () => new Promise(r => { resolve = r; });
  const pending = useDiaryStore.getState().generateDiary(7, "测试伙伴", day);
  let fetches = 0;
  memoryApi.fetchDiaryReader = async () => { fetches++; return reader(); };
  const other = reader(null, { ...context, invalidated_dates: [] }, {role_id: 8});
  memoryApi.fetchDiaryReader = async () => { fetches++; return other; };
  await useDiaryStore.getState().loadDiaries(8);
  useDiaryStore.setState({ notice: "其他角色" });
  resolve({ status: "completed", date: day });
  await pending;
  assert.equal(fetches, 1);
  assert.equal(useDiaryStore.getState().reader, other);
  assert.equal(useDiaryStore.getState().notice, "其他角色");
  assert.equal(useDiaryStore.getState().generating, false);
});

test("request failure keeps invalidation and does not report success or retry automatically", async () => {
  reset();
  let calls = 0;
  memoryApi.generateDiary = async () => { calls++; throw new Error("synthetic offline failure"); };
  await useDiaryStore.getState().generateDiary(7, "测试伙伴", day);
  assert.equal(calls, 1);
  assert.equal(useDiaryStore.getState().generating, false);
  assert.deepEqual(useDiaryStore.getState().reader.diary_context.invalidated_dates, context.invalidated_dates);
  assert.match(useDiaryStore.getState().notice, /失败/);
  assert.doesNotMatch(useDiaryStore.getState().notice, /已重新整理/);
});

test("browse month preserves selected day and selecting another day returns to its month", async () => {
  reset();
  const calls = [];
  memoryApi.fetchDiaryReader = async (_, options) => {
    calls.push([options.month, options.date]);
    return reader(null, context, {month: options.month, selected_date: options.date});
  };
  await useDiaryStore.getState().loadDiaries(7, false, {month: "2026-08"});
  assert.equal(useDiaryStore.getState().selectedDate, day);
  assert.equal(useDiaryStore.getState().monthAnchor.getMonth(), 7);
  await useDiaryStore.getState().loadDiaries(7, false, {date: "2026-09-03"});
  assert.deepEqual(calls, [["2026-08", day], ["2026-09", "2026-09-03"]]);
});

test("late reads cannot replace the newer date or cross cancellation, account and world boundaries", async () => {
  const auth = useAuthStore.getState(), chat = useChatStore.getState();
  try {
    for (const boundary of ["date", "cancel", "account", "world"]) {
      reset();
      let finish;
      memoryApi.fetchDiaryReader = () => new Promise(resolve => {finish = resolve;});
      const previous = useDiaryStore.getState().reader;
      const pending = useDiaryStore.getState().loadDiaries(7, false, {date: "2026-08-03"});
      if (boundary === "date") {
        memoryApi.fetchDiaryReader = async () => reader(null, context, {selected_date: "2026-09-04", month: "2026-09"});
        await useDiaryStore.getState().loadDiaries(7, false, {date: "2026-09-04"});
      }
      if (boundary === "cancel") useDiaryStore.getState().invalidateCache();
      if (boundary === "account") useAuthStore.setState({user: {user_id: "synthetic-other"}});
      if (boundary === "world") useChatStore.setState({conversationScopeByRoleId: {7: {lineageId: "another-world"}}});
      finish(reader({content: "迟到正文"}, context, {selected_date: "2026-08-03"}));
      await pending;
      if (boundary === "date") assert.equal(useDiaryStore.getState().reader.selected_date, "2026-09-04");
      else assert.equal(useDiaryStore.getState().reader, previous);
      useAuthStore.setState(auth, true);
      useChatStore.setState(chat, true);
    }
  } finally {
    useAuthStore.setState(auth, true);
    useChatStore.setState(chat, true);
  }
});

test("read failure is an error while the previous body remains tied to its own date", async () => {
  reset();
  const previous = useDiaryStore.getState().reader;
  memoryApi.fetchDiaryReader = async () => { throw new Error("synthetic offline"); };
  await useDiaryStore.getState().loadDiaries(7, false, {date: "2026-08-03"});
  assert.equal(useDiaryStore.getState().reader, previous);
  assert.equal(useDiaryStore.getState().selectedDate, "2026-08-03");
  assert.ok(useDiaryStore.getState().error);
  assert.equal(useDiaryStore.getState().refreshing, false);
});
