import assert from "node:assert/strict";
import test from "node:test";

import { findVoiceLintHits, FORBIDDEN_PATTERNS } from "../../../app/lib/voice-lint.ts";

test("FORBIDDEN_PATTERNS is non-empty and well-formed", () => {
  assert.ok(FORBIDDEN_PATTERNS.length >= 5);
  for (const entry of FORBIDDEN_PATTERNS) {
    assert.ok(entry.pattern instanceof RegExp);
    assert.equal(typeof entry.reason, "string");
    assert.ok(entry.reason.length > 0);
  }
});

test("findVoiceLintHits flags 先看...再决定 instructional copy", () => {
  const hits = findVoiceLintHits("先看现在记住了多少，再决定从哪一段开始翻。");
  assert.equal(hits.length, 1);
  assert.match(hits[0].reason, /instructional/);
});

test("findVoiceLintHits flags 继续上次的 verbose CTA", () => {
  const hits = findVoiceLintHits("继续上次的人，或者打开最近改过的角色");
  assert.equal(hits.length, 1);
  assert.match(hits[0].reason, /verbose CTA/);
});

test("findVoiceLintHits flags 更像成品 self-aware UI talk", () => {
  const hits = findVoiceLintHits("适合想要更轻、更安静、更像成品界面的感觉。");
  assert.equal(hits.length, 1);
  assert.match(hits[0].reason, /self-aware UI talk/);
});

test("findVoiceLintHits flags 每个账号独立 dev process leak", () => {
  const hits = findVoiceLintHits("每个账号独立保存模型渠道、密钥和能力路由。");
  assert.equal(hits.length, 1);
  assert.match(hits[0].reason, /dev process leak/);
});

test("findVoiceLintHits returns empty array for clean copy", () => {
  assert.deepEqual(findVoiceLintHits("记忆"), []);
  assert.deepEqual(findVoiceLintHits("角色"), []);
  assert.deepEqual(findVoiceLintHits("为 TA 起一个名字"), []);
});

test("findVoiceLintHits returns empty array for empty / whitespace", () => {
  assert.deepEqual(findVoiceLintHits(""), []);
  assert.deepEqual(findVoiceLintHits("   "), []);
});

test("findVoiceLintHits returns multiple hits when string matches multiple patterns", () => {
  // String hits both /先看.*再决定/ and /每日回声/.
  const hits = findVoiceLintHits("先看每日回声再决定要不要继续。");
  assert.equal(hits.length, 2);
  const reasons = hits.map((h) => h.reason).join(" | ");
  assert.match(reasons, /instructional/);
  assert.match(reasons, /decorative hero/);
});

test("findVoiceLintHits flags 正在把...过来 decorative hero loading", () => {
  const hits = findVoiceLintHits("正在把你们的故事接回来…");
  assert.equal(hits.length, 1);
  assert.match(hits[0].reason, /decorative hero loading/);
});

test("findVoiceLintHits flags 不再 X dev process leak", () => {
  const hits = findVoiceLintHits("不再提供昵称或额外身份抽象");
  assert.equal(hits.length, 1);
  assert.match(hits[0].reason, /dev process leak/);
});
