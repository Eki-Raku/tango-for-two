import assert from "node:assert/strict";
import test from "node:test";

import { openAndroidBackgroundRunSettings, readAndroidBackgroundRunStatus } from "../../../app/lib/androidBackgroundRun.ts";

test("后台运行状态只信任原生桥返回的布尔豁免值", async () => {
  globalThis.window = {};
  assert.equal(await readAndroidBackgroundRunStatus(), null);

  window.T2NativeBridge = { async getBackgroundRunStatus() {
    assert.equal(this, window.T2NativeBridge, "调用使用预期的桥对象");
    return JSON.stringify({ unrestricted: false, vendor: "xiaomi" });
  } };
  assert.deepEqual(await readAndroidBackgroundRunStatus(), { unrestricted: false, vendor: "xiaomi" });

  window.T2NativeBridge = { getBackgroundRunStatus: async () => JSON.stringify({ unrestricted: false, vendor: "xiaomi" }) };
  assert.deepEqual(await readAndroidBackgroundRunStatus(), { unrestricted: false, vendor: "xiaomi" });

  window.T2NativeBridge = { getBackgroundRunStatus: async () => JSON.stringify({ unrestricted: true, vendor: "samsung" }) };
  assert.deepEqual(await readAndroidBackgroundRunStatus(), { unrestricted: true, vendor: "android" });

  for (const raw of ["", "{}", JSON.stringify({ unrestricted: "true" })]) {
    window.T2NativeBridge = { getBackgroundRunStatus: async () => raw };
    assert.equal(await readAndroidBackgroundRunStatus(), null);
  }
  window.T2NativeBridge = { getBackgroundRunStatus: async () => { throw new Error("bridge"); } };
  assert.equal(await readAndroidBackgroundRunStatus(), null);
});

test("打开系统设置只在原生桥确认启动时返回成功", async () => {
  globalThis.window = {};
  assert.equal(await openAndroidBackgroundRunSettings(), false);
  window.T2NativeBridge = { openBackgroundRunSettings: async () => true };
  assert.equal(await openAndroidBackgroundRunSettings(), true);
  window.T2NativeBridge = { openBackgroundRunSettings: async () => false };
  assert.equal(await openAndroidBackgroundRunSettings(), false);
  window.T2NativeBridge = { openBackgroundRunSettings: async () => { throw new Error("bridge"); } };
  assert.equal(await openAndroidBackgroundRunSettings(), false);
  delete globalThis.window;
});
