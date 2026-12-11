import assert from "node:assert/strict";
import test from "node:test";

import { runShutter } from "../../../../app/components/transition/shutterAnimation.ts";

const flush = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function shutter(autoFinish = true) {
  const records = [];
  const part = name => ({
    ownerDocument: { documentElement: { clientWidth: 1440, clientHeight: 900 } },
    clientHeight: 2160,
    animate(frames, options) {
      const done = deferred();
      const record = { name, frames, options, done, cancelled: false };
      records.push(record);
      if (autoFinish) done.resolve();
      return { finished: done.promise, cancel() { record.cancelled = true; done.reject(new Error("cancelled")); } };
    },
  });
  return { parts: Object.fromEntries(["rig", "leafA", "leafB", "card"].map(name => [name, part(name)])), records };
}

test("opening waits for the target commit even after the normal card timing ends", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { parts, records } = shutter();
  const committed = deferred();
  let navigations = 0;
  let finished = false;
  const running = runShutter(parts, 0, () => { navigations += 1; return committed.promise; }).then(() => { finished = true; });
  await flush();
  assert.equal(navigations, 1);
  assert.equal(records.filter(record => record.name === "card").length, 1);
  context.mock.timers.tick(5000);
  await flush();
  assert.equal(finished, false);
  assert.equal(records.filter(record => record.name === "leafA").length, 1, "closed leaf must not open over the old page");
  committed.resolve();
  await running;
  assert.equal(records.filter(record => record.name === "leafA").length, 2);
  assert.equal(records.filter(record => record.name === "card").length, 2);
  assert.equal(navigations, 1);
  assert.ok(records.every(record => record.cancelled), "all owned animations are released");
});

test("a cached target still holds closed for 400ms without delaying navigation", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { parts, records } = shutter();
  let navigations = 0;
  const running = runShutter(parts, 7, () => { navigations += 1; });
  await flush();
  assert.equal(navigations, 1);
  context.mock.timers.tick(399);
  await flush();
  assert.equal(records.filter(record => record.name === "leafA").length, 1);
  context.mock.timers.tick(1);
  await running;
  assert.equal(records.filter(record => record.name === "leafA").length, 2);
});

test("cancelling before the close never performs a late navigation", async () => {
  const { parts, records } = shutter(false);
  const controller = new AbortController();
  let navigations = 0;
  const running = runShutter(parts, 0, () => { navigations += 1; }, { signal: controller.signal });
  assert.equal(records.length, 2);
  controller.abort();
  await running;
  records.forEach(record => record.done.resolve());
  await flush();
  assert.equal(navigations, 0);
  assert.ok(records.every(record => record.cancelled));
});

test("history navigation compensates for the omitted close and starts at the viewport edge", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { parts, records } = shutter();
  const running = runShutter(parts, 90, () => {}, { alreadyClosed: true });
  await flush();
  context.mock.timers.tick(679);
  await flush();
  assert.equal(records.filter(record => record.name === "leafA").length, 1);
  context.mock.timers.tick(1);
  await running;
  const opening = records.filter(record => record.name === "leafA")[1];
  assert.equal(opening.options.duration, 320);
  assert.equal(opening.frames[1].transform, "translateY(-731.8px)");
});

test("cancelling during target loading releases waits without starting an opening", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { parts, records } = shutter();
  const controller = new AbortController();
  const committed = deferred();
  let navigations = 0;
  const running = runShutter(parts, 90, () => { navigations += 1; return committed.promise; }, { signal: controller.signal });
  await flush();
  controller.abort();
  await running;
  context.mock.timers.tick(5000);
  committed.resolve();
  await flush();
  assert.equal(navigations, 1);
  assert.equal(records.filter(record => record.name === "leafA").length, 1);
  assert.ok(records.every(record => record.cancelled));
});

test("reduced motion skips animations but retains the target readiness barrier", async () => {
  const { parts, records } = shutter();
  const committed = deferred();
  let finished = false;
  const running = runShutter(parts, 0, () => committed.promise, { reducedMotion: true }).then(() => { finished = true; });
  await flush();
  assert.equal(finished, false);
  assert.equal(records.length, 0);
  committed.resolve();
  await running;
  assert.equal(finished, true);
});

test("reduced motion readiness can be cancelled on provider unmount", async () => {
  const { parts, records } = shutter();
  const controller = new AbortController();
  const committed = deferred();
  const running = runShutter(parts, 0, () => committed.promise, { reducedMotion: true, signal: controller.signal });
  controller.abort();
  await running;
  assert.equal(records.length, 0);
});

test("navigation errors reach the provider and release owned animation resources", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { parts, records } = shutter();
  const failure = new Error("navigation failed");
  const running = runShutter(parts, 0, () => Promise.reject(failure));
  const rejected = assert.rejects(running, failure);
  await flush();
  context.mock.timers.tick(260);
  await rejected;
  assert.equal(records.filter(record => record.name === "leafA").length, 1);
  assert.ok(records.every(record => record.cancelled));
});
