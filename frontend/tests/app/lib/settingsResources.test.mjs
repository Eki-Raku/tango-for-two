import assert from "node:assert/strict";
import test from "node:test";
import { invalidateSettings, readSettings, settingsDependencies, settingsWriteDomain, subscribeSettings } from "../../../app/features/settings/settingsResources.ts";

test("game package changes reach dependent views within one account session", () => {
  const changed = [];
  const stops = [
    subscribeSettings("a", settingsDependencies("/personal-usage"), () => changed.push("usage")),
    subscribeSettings("a", settingsDependencies("/my/models"), () => changed.push("personal")),
    subscribeSettings("a", settingsDependencies("/my/package-offers"), () => changed.push("offers")),
    subscribeSettings("b", settingsDependencies("/my/package-offers"), () => changed.push("wrong-account")),
  ];
  try { invalidateSettings("a", "packages"); assert.deepEqual(changed, ["usage", "personal", "offers"]); }
  finally { stops.forEach(stop => stop()); }
  assert.ok(settingsDependencies("/personal-usage").includes("redemptions"));
  assert.equal(settingsWriteDomain("/my/package-redemptions/preview"), null);
  assert.equal(settingsWriteDomain("/my/models/connections/1/test"), null);
});

test("shared reads survive one consumer leaving; last consumer owns cancellation", async () => {
  let calls = 0, signal, resolve;
  const load = s => { calls++; signal = s; return new Promise(r => { resolve = r; }); };
  const first = readSettings("shared", "/my/package-offers", load);
  const second = readSettings("shared", "/my/package-offers", load);
  assert.equal(calls, 1); first.release(); assert.equal(signal.aborted, false);
  resolve({ items: [1] }); assert.deepEqual(await second.promise, { items: [1] }); second.release();
  const last = readSettings("shared", "/my/package-offers", load);
  last.release(); assert.equal(signal.aborted, true); resolve({ items: [2] });
  await assert.rejects(last.promise, { name: "AbortError" });
});

test("invalidation aborts an old response and allows a fresh request immediately", async () => {
  let resolveOld;
  const old = readSettings("race", "/my/package-offers", () => new Promise(resolve => { resolveOld = resolve; }));
  invalidateSettings("race", "packages");
  const fresh = readSettings("race", "/my/package-offers", async () => ({ items: ["renamed"] }));
  assert.deepEqual(await fresh.promise, { items: ["renamed"] });
  resolveOld({ items: ["old"] }); await assert.rejects(old.promise, { name: "AbortError" });
  old.release(); fresh.release();
});

test("different backend/account/session scopes never merge reads and failures can retry", async () => {
  let calls = 0;
  const a = readSettings("backend-a/account/session", "/my/package-offers", async () => { calls++; throw new Error("offline"); });
  const b = readSettings("backend-b/account/session", "/my/package-offers", async () => { calls++; return ["other"]; });
  await assert.rejects(a.promise, /offline/); assert.deepEqual(await b.promise, ["other"]); assert.equal(calls, 2);
  const retry = readSettings("backend-a/account/session", "/my/package-offers", async () => ["restored"]);
  assert.deepEqual(await retry.promise, ["restored"]); a.release(); b.release(); retry.release();
});
