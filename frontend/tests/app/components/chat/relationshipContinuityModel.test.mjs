import assert from "node:assert/strict";
import test from "node:test";

import {
  continuityScopeKey,
  continuityPreview,
  continuitySummaryItems,
  continuityMemoryTitle,
  continuityDate,
  diaryRecordHref,
  resolveContinuityResults,
  selectVisibleCognition,
  selectLatestDiary,
  selectRecentMemories,
} from "../../../../app/components/chat/relationshipContinuityModel.ts";

test("sentence joins become separate entries without splitting embedded semicolons", () => {
  assert.deepEqual(continuitySummaryItems("先处理文件。；再接孩子。；今天打招呼。"), ["先处理文件。", "再接孩子。", "今天打招呼。"]);
  assert.deepEqual(continuitySummaryItems("先处理文件；晚一点再聊。"), ["先处理文件；晚一点再聊。"]);
  assert.deepEqual(continuitySummaryItems("第一段\n\n第二段"), ["第一段", "第二段"]);
  assert.deepEqual(continuitySummaryItems(""), []);
});

test("body-derived life titles fall back while meaningful titles and records stay intact", () => {
  const summary = "合成生活结果，保留原始说明。".repeat(8);
  const record = { title: summary.slice(0, 128), summary, content: "完整生活详情", tags: ["life", "solo"] };
  const before = structuredClone(record);
  assert.equal(continuityMemoryTitle(record), "生活记录");
  assert.equal(continuityPreview(record), summary);
  assert.equal(continuityMemoryTitle({ ...record, title: "收到你的问候", tags: [] }), "收到你的问候");
  assert.equal(continuityMemoryTitle({ ...record, title: "委托中的停顿" }), "委托中的停顿");
  assert.equal(continuityMemoryTitle({ ...record, title: "另有含义的长标题".repeat(10) }), "另有含义的长标题".repeat(10));
  assert.deepEqual(record, before);
});

test("continuity dates follow the account timezone across the reported UTC midnight boundary", () => {
  const record = { id: 1, memory_type: "long_term", updated_at: "2026-10-11T03:21:00" };
  const before = structuredClone(record);
  assert.equal(continuityDate(record, "Asia/Singapore"), "10月11日");
  assert.equal(continuityDate(record, "America/Los_Angeles"), "10月10日");
  assert.equal(continuityDate(record, "invalid-timezone"), "10月11日");
  assert.equal(continuityDate({ ...record, updated_at: "invalid" }, "Asia/Singapore"), "时间未知");
  assert.deepEqual(record, before);
});

function dashboard(overrides = {}) {
  return {
    short_term: [],
    long_term: [],
    diary: [],
    persona: {},
    relationship_state: {},
    stats: { short_term_count: 0, long_term_count: 0, diary_count: 0 },
    ...overrides,
  };
}

test("recent memories merge short and long term facts and keep the newest two", () => {
  const result = selectRecentMemories(dashboard({
    short_term: [
      { id: 1, memory_type: "short_term", content: "older", created_at: "2026-07-10T10:00:00Z" },
      { id: 3, memory_type: "short_term", content: "newest", created_at: "2026-07-12T10:00:00Z" },
    ],
    long_term: [
      { id: 2, memory_type: "long_term", content: "updated", created_at: "2026-07-09T10:00:00Z", updated_at: "2026-07-11T10:00:00Z" },
    ],
  }));

  assert.deepEqual(result.map((entry) => entry.id), [3, 2]);
});

test("invalid timestamps sort behind dated memories without mutating dashboard arrays", () => {
  const shortTerm = [
    { id: 4, memory_type: "short_term", content: "undated" },
    { id: 5, memory_type: "short_term", content: "dated", created_at: "2026-07-13T10:00:00Z" },
  ];

  assert.deepEqual(selectRecentMemories(dashboard({ short_term: shortTerm }), 5).map((entry) => entry.id), [5, 4]);
  assert.deepEqual(shortTerm.map((entry) => entry.id), [4, 5]);
});

test("continuity hides facts explicitly excluded by the user", () => {
  const result = selectRecentMemories(dashboard({
    short_term: [
      {
        id: 11,
        memory_type: "short_term",
        content: "do not show",
        created_at: "2026-07-14T10:00:00Z",
        metadata: { continuity_hidden: true },
      },
      {
        id: 12,
        memory_type: "short_term",
        content: "show this",
        created_at: "2026-07-13T10:00:00Z",
      },
    ],
  }));

  assert.deepEqual(result.map((entry) => entry.id), [12]);
});

test("latest diary follows business date despite later corrections of an older entry", () => {
  const input = dashboard({
    diary: [
      { id: 8, memory_key: "diary-2026-07-12", memory_type: "diary", content: "first", created_at: "2026-07-12T10:00:00Z" },
      { id: 9, memory_key: "diary-2026-07-11", memory_type: "diary", content: "revised", created_at: "2026-07-11T10:00:00Z", updated_at: "2026-07-13T10:00:00Z" },
    ],
  });

  assert.equal(selectLatestDiary(input)?.id, 8);
  assert.equal(diaryRecordHref(input.diary[0]), "/diary?date=2026-07-12");
  assert.equal(diaryRecordHref({title: "2026-02-30 日记"}), "/diary");
  assert.equal(selectLatestDiary(dashboard()), null);
});

test("preview prefers summary, normalizes whitespace, and truncates with one ellipsis", () => {
  assert.equal(
    continuityPreview({ id: 1, memory_type: "long_term", title: "title", summary: "  remembered\n   together  ", content: "raw" }),
    "remembered together",
  );
  assert.equal(
    continuityPreview({ id: 2, memory_type: "short_term", title: "title", summary: " ", content: "  fallback   content " }),
    "fallback content",
  );
  assert.equal(
    continuityPreview({ id: 3, memory_type: "short_term", title: "only title", summary: " ", content: " " }),
    "only title",
  );
  assert.equal(
    continuityPreview({ id: 4, memory_type: "short_term", content: "1234567890abcdef" }, 10),
    "123456789…",
  );
});

test("scope key isolates backend account and role while disabled scopes stay empty", () => {
  const base = continuityScopeKey({ enabled: true, backendPath: "https://api-a", accountId: "user-a", roleId: 7 });
  assert.notEqual(base, continuityScopeKey({ enabled: true, backendPath: "https://api-b", accountId: "user-a", roleId: 7 }));
  assert.notEqual(base, continuityScopeKey({ enabled: true, backendPath: "https://api-a", accountId: "user-b", roleId: 7 }));
  assert.notEqual(base, continuityScopeKey({ enabled: true, backendPath: "https://api-a", accountId: "user-a", roleId: 8 }));
  assert.equal(continuityScopeKey({ enabled: false, backendPath: "https://api-a", accountId: "user-a", roleId: 7 }), "");
  assert.equal(continuityScopeKey({ enabled: true, backendPath: "https://api-a", accountId: "", roleId: 7 }), "");
});

test("partial API failure keeps the fulfilled result and the cached sibling", () => {
  const cachedDashboard = dashboard({ short_term: [{ id: 10, memory_type: "short_term", content: "cached" }] });
  const relationship = { role_id: 7, relationship_summary: { text: "still growing" } };
  const result = resolveContinuityResults(
    { relationship: null, dashboard: cachedDashboard },
    { status: "fulfilled", value: relationship },
    { status: "rejected", reason: new Error("offline") },
  );

  assert.equal(result.snapshot.relationship, relationship);
  assert.equal(result.snapshot.dashboard, cachedDashboard);
  assert.equal(result.relationshipFailed, false);
  assert.equal(result.dashboardFailed, true);
});

test("visible cognition groups public sections and never accepts private hypotheses", () => {
  const result = selectVisibleCognition({
    user_model: [{ id: "u1", key: "preference.quiet", summary: "你更喜欢安静的陪伴" }],
    shared_history: [{ id: "h1", key: "milestone.rain", summary: "一起等过一场雨" }],
    relationship_model: [{ id: "r1", key: "open.promise", summary: "还有一个约定没有完成" }],
    role_adaptations: [],
    private_hypotheses: [{ id: "x", key: "hidden", summary: "不应出现" }],
  });

  assert.deepEqual(result.map((group) => group.title), ["角色眼中的你", "共同经历", "默契与未完事项"]);
  assert.doesNotMatch(JSON.stringify(result), /不应出现|private_hypotheses/);
});

test("continuity orders UTC storage dates and explicit offsets as the same timeline", () => {
  const result = selectRecentMemories(dashboard({short_term: [
    {id: 1, created_at: "2026-09-27T16:31:00", content: "new"},
    {id: 2, created_at: "2026-09-28T00:25:00+08:00", content: "old"},
  ]}));
  assert.deepEqual(result.map(item => item.id), [1, 2]);
});
