import assert from "node:assert/strict";
import test from "node:test";
import { memoryHistoryLabel, memoryHistoryNotice, reversibleHistoryAction } from "../../../../app/features/memory/memoryHistoryPresentation.ts";

const record = (reason, authority = false) => ({ id: 1, memory_type: "short_term", content: "合成事实", presentation: { view: "history", reason, correction_authority_active: authority } });

test("TTL expiry and user-forget have different labels and consequences", () => {
  assert.equal(memoryHistoryLabel(record("ttl_expired")), "保留期已过");
  assert.equal(memoryHistoryLabel(record("user_forgotten")), "已主动遗忘");
  assert.match(memoryHistoryNotice(record("ttl_expired")), /普通短期记忆召回/);
  assert.match(memoryHistoryNotice(record("user_forgotten")), /全部时间线.*不会再使用/);
});

test("expired correction authority is disclosed without promising total non-use", () => {
  assert.match(memoryHistoryNotice(record("ttl_expired", true)), /纠正仍用于约束旧事实/);
  assert.equal(memoryHistoryLabel(record("source_corrected")), "纠正后失效");
});

test("history controls never revive forgotten, corrected or expired records", () => {
  for (const reason of ["user_forgotten", "forgotten_source", "source_corrected", "ttl_expired", "validity_inactive", "source_ineligible"]) {
    assert.equal(reversibleHistoryAction(record(reason)), null);
  }
  assert.deepEqual(reversibleHistoryAction(record("user_marked_incorrect")), { action: "mark_incorrect", label: "撤销不正确标记" });
  assert.deepEqual(reversibleHistoryAction(record("continuity_hidden")), { action: "hide_from_continuity", label: "撤销暂停使用" });
});

test("continuity pause discloses recall effects, retained record and bounded undo", () => {
  assert.equal(memoryHistoryLabel(record("continuity_hidden")), "已暂停使用");
  assert.match(memoryHistoryNotice(record("continuity_hidden")), /暂停用于当前记忆召回和关系脉络.*原记录仍保留/);
  assert.match(memoryHistoryNotice(record("continuity_hidden")), /只移除此项限制.*其他有效性条件仍需满足/);
});
