import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";
import { readChatStoreSource } from "../../../helpers/chatStoreSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";


const apiSource = readApiSource();
const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");
const storeSource = readChatStoreSource();

test("chat history scopes by chapter without a separate chapter list client", () => {
  assert.doesNotMatch(apiSource, /\/chat\/chapters/);
  assert.match(apiSource, /chapter_id: chapterId/);
});

test("chat store isolates caches and SSE events by chapter", () => {
  assert.match(storeSource, /chat:\$\{roleId\}:chapter:\$\{chapterId \?\? "active"\}/);
  assert.match(storeSource, /eventMatchesChapter\(payload\.chapter_id, chapterId\)/);
  assert.match(storeSource, /requestedChapterId/);
  assert.match(storeSource, /loadedChapterId/);
});

test("legacy chapter transport remains compatible but the chat page no longer exposes it", () => {
  assert.doesNotMatch(chatSource, /fetchChapters/);
  assert.doesNotMatch(chatSource, /startChapter/);
  assert.doesNotMatch(chatSource, /对话章节/);
  assert.doesNotMatch(chatSource, /从这里继续/);
});
