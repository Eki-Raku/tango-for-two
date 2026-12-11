import assert from "node:assert/strict";
import test from "node:test";
import { compareClientVersion, createClientVersionCheck, currentDocumentUrl, loadedClientCommit, readPublishedClientCommit } from "../../../app/lib/client-version.ts";
import { resolveBuildCommit } from "../../../scripts/build-commit.mjs";

const A = "a".repeat(40), B = "b".repeat(40);
const response = (commit, component = "frontend") => ({ ok: true, json: async () => ({ component, commit }) });

test("build identity requires the full lowercase commit and missing identity stays unknown", () => {
  assert.equal(resolveBuildCommit(""), "unknown");
  assert.equal(resolveBuildCommit("unknown"), "unknown");
  assert.equal(resolveBuildCommit(A), A);
  assert.equal(loadedClientCommit, "unknown");
  for (const value of [A.toUpperCase(), A.slice(0, 7), ` ${A}`, `feature/${A}`]) assert.throws(() => resolveBuildCommit(value));
});

test("only a full frontend metadata identity can establish same/different; rollback is different", () => {
  assert.equal(readPublishedClientCommit({ component: "frontend", commit: A }), A);
  for (const value of [null, {}, { component: "backend", commit: A }, { component: "frontend", commit: "unknown" },
    { component: "frontend", commit: A.toUpperCase() }, { component: "frontend", commit: A.slice(0, 7) }]) {
    assert.equal(readPublishedClientCommit(value), null);
  }
  assert.equal(compareClientVersion(A, A), "same");
  assert.equal(compareClientVersion(A, B), "different");
  assert.equal(compareClientVersion(B, A), "different");
  for (const [loaded, published] of [["unknown", A], [A, null], ["unknown", "unknown"]]) {
    assert.equal(compareClientVersion(loaded, published), "unknown");
  }
});

test("the new document URL retains the current origin, path, encoded query and fragment", () => {
  const current = "https://example.test//roles/100/edit?draft=a%2Fb&x=1#field%20two";
  assert.equal(currentDocumentUrl(current), current);
  for (const invalid of ["/roles", "javascript:alert(1)", "https://secret@example.test/"]) assert.equal(currentDocumentUrl(invalid), null);
});

test("checks are single flight, bypass caches/credentials/redirects, and retain their compile-time identity", async () => {
  let finish;
  const calls = [], seen = [];
  const watcher = createClientVersionCheck({ loaded: A, onPublished: value => seen.push(value), fetcher: (url, options) => {
    calls.push({ url, options }); return new Promise(resolve => { finish = () => resolve(response(B)); });
  } });
  const one = watcher.check(), two = watcher.check();
  assert.equal(one, two); assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/t2-build-version.json");
  assert.deepEqual({ ...calls[0].options, signal: null }, { cache: "no-store", credentials: "omit", redirect: "error", signal: null });
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  finish(); await one;
  assert.deepEqual(seen, [B]); assert.equal(compareClientVersion(A, seen[0]), "different");
  watcher.dispose();
});

test("HTTP, parse, malformed and unknown metadata do not publish false same/different results", async () => {
  const seen = [];
  for (const fetcher of [async () => ({ ok: false }), async () => { throw new Error("offline"); },
    async () => ({ ok: true, json: async () => { throw new Error("html"); } }),
    async () => response(A, "backend"), async () => response("unknown")]) {
    const watcher = createClientVersionCheck({ loaded: A, onPublished: value => seen.push(value), fetcher });
    await watcher.check(); watcher.dispose();
  }
  assert.deepEqual(seen, []);
});

test("unmount cancellation rejects late metadata even when the transport ignores AbortSignal", async () => {
  let finish, signal;
  const seen = [];
  const watcher = createClientVersionCheck({ loaded: A, onPublished: value => seen.push(value), fetcher: (_, options) => {
    signal = options.signal; return new Promise(resolve => { finish = () => resolve(response(B)); });
  } });
  const pending = watcher.check(); watcher.dispose();
  assert.equal(signal.aborted, true); finish(); await pending;
  await watcher.check(); assert.deepEqual(seen, []);
});

test("timeout cancellation rejects late metadata without changing known notification state", async () => {
  let finish, signal;
  const seen = [B];
  const watcher = createClientVersionCheck({ loaded: A, timeoutMs: 1, onPublished: value => seen.push(value), fetcher: (_, options) => {
    signal = options.signal; return new Promise(resolve => { finish = () => resolve(response(A)); });
  } });
  const pending = watcher.check();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(signal.aborted, true); finish(); await pending;
  assert.deepEqual(seen, [B]); watcher.dispose();
});

test("a client with unknown loaded identity cannot pretend it knows a deployment match", async () => {
  let calls = 0;
  const watcher = createClientVersionCheck({ loaded: "unknown", onPublished: () => assert.fail("unknown identity"), fetcher: async () => {
    calls++; return response(A);
  } });
  await watcher.check(); watcher.dispose(); assert.equal(calls, 0);
});
