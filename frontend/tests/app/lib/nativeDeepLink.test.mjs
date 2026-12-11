import assert from "node:assert/strict";
import test from "node:test";

import { installNativeDeepLinkBridge, parseT2DeepLink } from "../../../app/lib/nativeDeepLink.ts";

test("native deep links map only explicit app routes", () => {
  assert.equal(parseT2DeepLink("t2://chat"), "/chat");
  assert.equal(parseT2DeepLink("T2://CHAT/"), "/chat");
  assert.equal(parseT2DeepLink("t2://memory"), "/memory");
  assert.equal(parseT2DeepLink("t2://roles/42/edit"), "/roles/42/edit");
  assert.equal(parseT2DeepLink("t2://schedule"), "/schedule");
  assert.equal(
    parseT2DeepLink("t2://online/52e94c8a-0ec6-4e1b-94c0-31cb4815fd74/24"),
    "/chat/online/52e94c8a-0ec6-4e1b-94c0-31cb4815fd74?message=24",
  );
});

test("native deep links reject queries, fragments, credentials, and unknown routes", () => {
  for (const candidate of [
    "https://example.test/chat",
    "game://chat",
    "xoul://chat",
    "t2://chat?next=https://evil.test",
    "t2://chat#fragment",
    "t2://user:pass@chat",
    "t2://chat:443",
    "t2:///chat",
    "t2://roles/1%2fedit",
    "t2://roles/0/edit",
    "t2://roles/1/delete",
    "t2://characters",
    "t2://unknown",
    "t2://settings/advanced",
    "t2://online/123/24",
    "t2://online/52e94c8a-0ec6-4e1b-94c0-31cb4815fd74/0",
  ]) {
    assert.equal(parseT2DeepLink(candidate), null, candidate);
  }
});

test("native pending routes are consumed once; event payloads do not supply routes", async () => {
  const previousWindow = globalThis.window;
  const testWindow = new EventTarget();
  let pending = "t2://memory";
  testWindow.T2NativeBridge = {
    async takePendingDeepLink() {
      const route = pending;
      pending = null;
      return route;
    },
  };
  globalThis.window = testWindow;
  try {
    const routes = [];
    const abandoned = installNativeDeepLinkBridge(() => assert.fail("卸载的监听器不应消费待处理通知"));
    abandoned();
    const uninstall = installNativeDeepLinkBridge((route) => routes.push(route));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(routes, ["/memory"]);
    pending = "t2://roles/9/edit";
    const signal = () => testWindow.dispatchEvent(new CustomEvent("t2-native-deep-link", { detail: "t2://settings" }));
    signal();
    signal();
    await Promise.resolve();
    assert.deepEqual(routes, ["/memory", "/roles/9/edit"]);
    assert.equal(pending, null);
    uninstall();
    pending = "t2://profile";
    signal();
    await Promise.resolve();
    assert.deepEqual(routes, ["/memory", "/roles/9/edit"]);
    assert.equal(pending, "t2://profile");
  } finally {
    globalThis.window = previousWindow;
  }
});

test("online notification navigation preserves every generated role and exact safe cursor", () => {
  for (const salt of [0, 1, 15, 65535, 2147483647]) {
    const role = `a0b1c2d3-e4f5-4567-8765-${salt.toString(16).padStart(12, "0")}`;
    for (const variant of [role, role.toUpperCase()]) {
      for (const cursor of [1, 2, 2**31, 2**32, Number.MAX_SAFE_INTEGER]) {
        for (const trailingSlash of ["", "/"]) {
          const url = `t2://online/${variant}/${cursor}${trailingSlash}`;
          assert.equal(parseT2DeepLink(url), `/chat/online/${role}?message=${cursor}`);
        }
      }
      for (const cursor of ["0", "-1", "01", "1.5", "9007199254740992", "9007199254740993"]) {
        assert.equal(parseT2DeepLink(`t2://online/${variant}/${cursor}`), null);
      }
    }
  }
});

test("an asynchronous notification received after page teardown cannot navigate it", async () => {
  const previous = globalThis.window;
  const surface = new EventTarget();
  globalThis.window = surface;
  try {
    let deliver;
    surface.T2NativeBridge = { takePendingDeepLink: () => new Promise(resolve => { deliver = resolve; }) };
    const routes = [];
    const close = installNativeDeepLinkBridge(route => routes.push(route));
    await Promise.resolve();
    close();
    deliver("t2://memory");
    await Promise.resolve();
    assert.deepEqual(routes, []);
  } finally {
    globalThis.window = previous;
  }
});
