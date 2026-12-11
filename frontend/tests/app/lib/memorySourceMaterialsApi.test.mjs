import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

test("source memory API keeps parent scope, index cursor, snapshot, backend and abort signal on read-only requests", async () => {
  const source = readFileSync(new URL("../../../app/lib/api/memory.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = [], exports = {};
  vm.runInNewContext(compiled, { exports, URLSearchParams, require: () => ({ request: (url, options) => { calls.push({ url, options }); return Promise.resolve("synthetic result"); } }) });
  const controller = new AbortController();
  const options = { lineageId: "world/one", revisionId: "revision+one", signal: controller.signal };
  assert.equal(await exports.memoryApi.getProvenanceMemories(4, 7, options, "https://fixture.invalid/api-a"), "synthetic result");
  await exports.memoryApi.getProvenanceMemories(4, 7, { ...options, afterIndex: 10, snapshot: "snapshot+one", limit: 10 }, "https://fixture.invalid/api-a");
  const first = new URL(calls[0].url, "https://fixture.invalid");
  assert.equal(first.pathname, "/memory/entry/4/provenance/memories");
  assert.equal(first.searchParams.get("role_id"), "7"); assert.equal(first.searchParams.get("lineage_id"), "world/one");
  assert.equal(first.searchParams.get("revision_id"), "revision+one"); assert.equal(first.searchParams.get("after_index"), "0");
  const next = new URL(calls[1].url, "https://fixture.invalid");
  assert.equal(next.searchParams.get("after_index"), "10"); assert.equal(next.searchParams.get("snapshot"), "snapshot+one");
  assert.equal(next.searchParams.get("limit"), "10");
  for (const call of calls) { assert.equal(call.options.method, "GET"); assert.equal(call.options.backendPath, "https://fixture.invalid/api-a"); assert.equal(call.options.signal, controller.signal); assert.equal(call.options.body, undefined); }
});
