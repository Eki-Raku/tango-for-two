import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeNativeNotificationDelivery,
  normalizeNativeNotificationPermission,
} from "../../../app/lib/nativeNotifications.ts";

test("native notification permission preserves prompt and denied states", () => {
  assert.equal(normalizeNativeNotificationPermission("granted"), "granted");
  assert.equal(normalizeNativeNotificationPermission("denied"), "denied");
  assert.equal(normalizeNativeNotificationPermission("prompt-with-rationale"), "prompt");
  assert.equal(normalizeNativeNotificationPermission("prompt"), "prompt");
  assert.equal(normalizeNativeNotificationPermission("unexpected"), "unavailable");
});

test("native notification delivery never collapses permission failures into success", () => {
  assert.equal(normalizeNativeNotificationDelivery("sent"), "sent");
  assert.equal(normalizeNativeNotificationDelivery("suppressed"), "suppressed");
  assert.equal(normalizeNativeNotificationDelivery("denied"), "denied");
  assert.equal(normalizeNativeNotificationDelivery("permission_required"), "permission_required");
  assert.equal(normalizeNativeNotificationDelivery("unexpected"), "failed");
});
