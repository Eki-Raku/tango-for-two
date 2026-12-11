import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(request) {
  const code = ts.transpileModule(readFileSync(new URL("../../../app/lib/api/chat.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)(name => { assert.equal(name, "./core"); return { request }; }, exports);
  return exports.chatApi;
}

test("presence reads pass the initiating session and abort signal through both compatible paths", async () => {
  const calls = [], controller = new AbortController();
  const api = load(async (...args) => { calls.push(args); if (calls.length === 1) throw new Error("first path unavailable"); return { role_id: 7, status: "ready", current: { kind: "available" } }; });
  const scope = { expectedSessionId: "synthetic-session", signal: controller.signal };
  assert.deepEqual(await api.fetchRolePresenceStatus(7, "https://offline.example.test", scope), { role_id: 7, kind: "available" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], "/schedule/today?role_id=7");
  for (const [, options] of calls) { assert.equal(options.signal, scope.signal); assert.equal(options.expectedSessionId, scope.expectedSessionId); }
});

test("missing schedule does not become an unavailable role status", async () => {
  const api = load(async path => {
    if (path.startsWith("/proactive/")) throw new Error("status unavailable");
    return { status: "unavailable", current: null };
  });
  assert.equal(await api.fetchRolePresenceStatus(7), null);
});

test("aborted presence reads do not fall back or issue an already cancelled request", async () => {
  const controller = new AbortController(), calls = [];
  const api = load(async (...args) => { calls.push(args); controller.abort(); throw new Error("aborted"); });
  await api.fetchRolePresenceStatus(7, "https://offline.example.test", { expectedSessionId: "synthetic-session", signal: controller.signal });
  assert.equal(calls.length, 1);
  await api.fetchRolePresenceStatus(7, "https://offline.example.test", { expectedSessionId: "synthetic-session", signal: controller.signal });
  assert.equal(calls.length, 1);
});
