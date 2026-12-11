import assert from "node:assert/strict";
import test from "node:test";

import { parsePushRole, sameKey, stripPushRole, urlBase64ToUint8Array } from "../../../app/lib/webPushCore.ts";

test("push role accepts only positive safe integers", () => {
  assert.equal(parsePushRole("?push_role=42"), 42);
  for (const bad of ["", "?push_role=0", "?push_role=-1", "?push_role=1e3", "?push_role=abc", "?push_role=99999999999999999999"]) {
    assert.equal(parsePushRole(bad), 0, bad);
  }
});

test("strip push role keeps other query params", () => {
  assert.equal(stripPushRole("/chat", "?push_role=3"), "/chat");
  assert.equal(stripPushRole("/chat", "?a=1&push_role=3"), "/chat?a=1");
});

test("vapid key decodes base64url without padding", () => {
  const bytes = urlBase64ToUint8Array("AQID-_8");
  assert.deepEqual(Array.from(bytes), [1, 2, 3, 251, 255]);
  assert.ok(sameKey(bytes, Uint8Array.from([1, 2, 3, 251, 255])));
  assert.ok(!sameKey(bytes, Uint8Array.from([1, 2, 3])));
});
