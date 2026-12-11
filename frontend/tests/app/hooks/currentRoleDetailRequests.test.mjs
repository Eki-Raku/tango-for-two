import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

function acquireFunction() {
  const source = readFileSync(new URL("../../../app/hooks/useCurrentRoleDetail.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {}; vm.runInNewContext(compiled, { exports, require: () => ({}) });
  return exports.acquireRoleDetailRequest;
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

test("top indicator and a later mounted Outlet share the completed read while either remains", async () => {
  const acquire = acquireFunction(); let reads = 0;
  const first = acquire("scope", async () => { reads++; return { role_id: 1 }; });
  const detail = await first.promise;
  const outlet = acquire("scope", async () => { reads++; return { role_id: 2 }; });
  assert.equal(await outlet.promise, detail); assert.equal(reads, 1);
  first.release();
  const another = acquire("scope", async () => { reads++; return {}; });
  assert.equal(await another.promise, detail); assert.equal(reads, 1);
  outlet.release(); another.release();
  const nextVisit = acquire("scope", async () => { reads++; return { role_id: 1 }; });
  await nextVisit.promise; nextVisit.release(); assert.equal(reads, 2);
});

test("all subscribers leaving an ignored pending read releases it and old completion cannot clear the new round", async () => {
  const acquire = acquireFunction(), old = deferred(), next = deferred(); let reads = 0;
  const first = acquire("scope", () => { reads++; return old.promise; });
  const second = acquire("scope", () => { throw new Error("must share"); });
  assert.equal(first.promise, second.promise); first.release(); second.release(); second.release();
  const current = acquire("scope", () => { reads++; return next.promise; });
  old.resolve({ role_id: 1, name: "old" }); await first.promise;
  const lateOutlet = acquire("scope", () => { throw new Error("old completion cleared new round"); });
  assert.equal(current.promise, lateOutlet.promise); next.resolve({ role_id: 1, name: "current" });
  assert.equal((await lateOutlet.promise).name, "current"); assert.equal(reads, 2);
  current.release(); lateOutlet.release();
});

test("different full request identities never share success or failure", async () => {
  const acquire = acquireFunction(); const calls = [];
  const keys = ["account-A/base-a/session-A/role1", "account-B/base-a/session-A/role1", "account-A/base-b/session-A/role1", "account-A/base-a/session-B/role1", "account-A/base-a/session-A/role2"];
  const requests = keys.map(key => acquire(key, async () => { calls.push(key); return key; }));
  assert.deepEqual(await Promise.all(requests.map(request => request.promise)), keys); assert.deepEqual(calls, keys);
  requests.forEach(request => request.release());
  const failed = acquire("failure", async () => { throw new Error("synthetic failure"); });
  await assert.rejects(failed.promise, /synthetic failure/); failed.release();
  const retry = acquire("failure", async () => "retry"); assert.equal(await retry.promise, "retry"); retry.release();
});
