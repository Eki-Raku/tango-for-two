import assert from "node:assert/strict";
import test from "node:test";
import { formatDateHeading, historyDateKey, splitByQuery } from "../../../../app/components/chat/chatHistorySearchModel.ts";

test("highlight splits every case-insensitive hit and keeps the original text", () => {
  const parts = splitByQuery("Hello 你好 hello", "hello");
  assert.deepEqual(parts.map(p => p.hit), [true, false, true]);
  assert.equal(parts.map(p => p.text).join(""), "Hello 你好 hello");
  assert.deepEqual(splitByQuery("无命中", "x"), [{ text: "无命中", hit: false }]);
  assert.deepEqual(splitByQuery("原文", "  "), [{ text: "原文", hit: false }]);
});

test("result dates use the account display timezone and keep unknown timestamps separate", () => {
  const time = Date.parse("2026-03-09T03:59:59Z") / 1000;
  assert.equal(historyDateKey(time, "America/New_York"), "2026-03-08");
  assert.equal(historyDateKey(time, "Asia/Shanghai"), "2026-03-09");
  assert.equal(historyDateKey(time), "2026-03-09");
  assert.equal(historyDateKey(undefined), "日期不详");
  assert.equal(formatDateHeading("2026-10-09"), "2026年10月9日");
  assert.equal(formatDateHeading("日期不详"), "日期不详");
});

test("literal hits keep their original positions for every prefix and repeated match", () => {
  for (const prefix of ["İ", "İİ", "e\u0301", "𝄞", "首段", ""]) {
    for (const word of ["z", "Σ", "😀", ".", "+*", "[a]", "\\", "$", "a|b"]) {
      const alternate = word.toLowerCase();
      const text = prefix + word + " / " + alternate + "\n";
      const parts = splitByQuery(text, word);
      assert.equal(parts.map(p => p.text).join(""), text);
      assert.deepEqual(parts.filter(p => p.hit).map(p => p.text), [word, alternate], text);
    }
  }
});

test("an expanded lowercase match still highlights the whole original character", () => {
  for (const query of ["i", "\u0307", "i\u0307", "İ"]) {
    assert.deepEqual(splitByQuery("试İ。", query), [
      {text: "试", hit: false}, {text: "İ", hit: true}, {text: "。", hit: false},
    ]);
  }
});
