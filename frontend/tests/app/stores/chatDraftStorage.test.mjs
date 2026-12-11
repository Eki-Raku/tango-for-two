import assert from "node:assert/strict";
import test from "node:test";
import { readConversationDrafts, scheduleConversationDraftWrite, writeConversationDrafts } from "../../../app/stores/chat/draftStorage.ts";

test("refresh drafts stay separate across backend, account, session and chapter", () => {
  const values = new Map();
  globalThis.window = { sessionStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  } };
  writeConversationDrafts("backend:a:login1", { "a:role:1": "未发出", "a:role:2": "另一世界" });
  assert.deepEqual(readConversationDrafts("backend:a:login1"), { "a:role:1": "未发出", "a:role:2": "另一世界" });
  for (const scope of ["backend:b:login1", "other:a:login1", "backend:a:login2"]) {
    assert.deepEqual(readConversationDrafts(scope), {});
  }
  writeConversationDrafts("backend:a:login1", {});
  assert.deepEqual(readConversationDrafts("backend:a:login1"), {});
  globalThis.window.sessionStorage.getItem = () => { throw new Error("blocked"); };
  assert.deepEqual(readConversationDrafts("backend:a:login1"), {});
  delete globalThis.window;
});

test("rapid edits persist once, and clearing a session cancels pending drafts", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  const host = new EventTarget();
  host.sessionStorage = {
    setItem: (_key, value) => writes.push(JSON.parse(value)),
    removeItem: () => writes.push(null),
    getItem: () => null,
  };
  globalThis.window = host;
  t.after(() => { delete globalThis.window; });
  scheduleConversationDraftWrite("session", { role: "第一笔" });
  scheduleConversationDraftWrite("session", { role: "最后一笔" });
  assert.deepEqual(writes, []);
  assert.deepEqual(readConversationDrafts("session"), { role: "最后一笔" });
  host.dispatchEvent(new Event("pagehide"));
  t.mock.timers.tick(180);
  assert.deepEqual(writes, [{ role: "最后一笔" }]);
  scheduleConversationDraftWrite("session", { role: "即将退出" });
  writeConversationDrafts("session", {});
  host.dispatchEvent(new Event("pagehide"));
  t.mock.timers.tick(180);
  assert.deepEqual(writes, [{ role: "最后一笔" }, null]);
});
