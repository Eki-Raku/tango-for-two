import assert from "node:assert/strict";
import test from "node:test";

import {
  TRUSTED_CREDENTIAL_STORAGE_KEY,
  clearTrustedCredential,
  formatDeviceLabel,
  getDeviceContext,
  getTrustedCredential,
  normalizeDisplayDeviceLabel,
  setTrustedCredential,
} from "../../../app/lib/device-identity.ts";


class MemoryStorage {
  values = new Map();
  onGet = null;

  getItem(key) {
    const value = this.values.get(key) ?? null;
    this.onGet?.(key);
    return value;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}


test("mac browser labels never expose the legacy MacIntel platform token", () => {
  const label = formatDeviceLabel({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/138.0",
    platform: "MacIntel",
    architecture: "x86_64",
    timezone: "Asia/Shanghai",
    language: "zh-CN",
    languages: ["zh-CN"],
    screen: "1512x982@2",
  });

  assert.equal(label, "Mac (Intel) · Chrome");
  assert.doesNotMatch(label, /MacIntel/);
});


test("mobile safari labels use a human device name", () => {
  assert.equal(formatDeviceLabel({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1",
    platform: "iPhone",
    architecture: "",
    timezone: "Asia/Shanghai",
    language: "zh-CN",
    languages: ["zh-CN"],
    screen: "390x844@3",
  }), "iPhone · Safari");
});


test("mixed-version session rows normalize legacy labels before rendering", () => {
  assert.equal(
    normalizeDisplayDeviceLabel(
      "Chrome on MacIntel",
      "Chrome on MacIntel",
    ),
    "Mac · Chrome",
  );
  assert.equal(
    normalizeDisplayDeviceLabel(
      "Mac · Chrome",
      "Mozilla/5.0 (Macintosh; ARM64 Mac OS X 14_4) Chrome/138.0",
    ),
    "Mac · Chrome",
  );
});


test("an invalid trusted-credential read cannot delete a valid credential committed after its snapshot", () => {
  globalThis.window = new EventTarget();
  globalThis.localStorage = new MemoryStorage();
  try {
    localStorage.setItem(TRUSTED_CREDENTIAL_STORAGE_KEY, "origin-less-legacy-credential");
    let interleaved = false;
    localStorage.onGet = (key) => {
      if (interleaved || key !== TRUSTED_CREDENTIAL_STORAGE_KEY) return;
      interleaved = true;
      localStorage.onGet = null;
      setTrustedCredential("cfcf43c332b222928b010940b8d5af6a", "https://api.game.test");
    };

    assert.equal(getTrustedCredential("https://api.game.test"), "");
    assert.equal(interleaved, true);
    assert.equal(
      JSON.parse(localStorage.getItem(TRUSTED_CREDENTIAL_STORAGE_KEY)).selector,
      "cfcf43c332b222928b010940b8d5af6a",
    );
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});

test("forgetting a trusted credential preserves the installation device identity", () => {
  globalThis.window = new EventTarget();
  window.location = { protocol: "https:", hostname: "game.test", search: "" };
  globalThis.document = { cookie: "", documentElement: { dataset: {} } };
  globalThis.localStorage = new MemoryStorage();
  try {
    const origin = "https://api.game.test";
    const selector = "cfcf43c332b222928b010940b8d5af6a";
    const { device_id } = getDeviceContext();
    assert.match(device_id, /^[a-f0-9-]{36}$/);
    setTrustedCredential(selector, origin);
    assert.equal(getTrustedCredential(origin), selector);
    assert.equal(getTrustedCredential("https://another.game.test"), "");
    clearTrustedCredential();
    assert.equal(getTrustedCredential(origin), "");
    assert.equal(getDeviceContext().device_id, device_id);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.localStorage;
  }
});
