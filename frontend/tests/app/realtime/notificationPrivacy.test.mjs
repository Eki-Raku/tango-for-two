import assert from "node:assert/strict";
import test from "node:test";

import * as notificationPrivacy from "../../../app/realtime/notificationPrivacy.ts";

const {
  notificationPrivacyKey,
  publishNotificationPrivacy,
  subscribeNotificationPrivacy,
  truncateNotificationPreview,
} = notificationPrivacy;

test("notification privacy events are isolated by backend and account", () => {
  const received = [];
  const unsubscribe = subscribeNotificationPrivacy("https://api-a", "account-a", (level) => received.push(level));

  publishNotificationPrivacy("https://api-a", "account-b", "full_preview");
  publishNotificationPrivacy("https://api-b", "account-a", "full_preview");
  publishNotificationPrivacy("https://api-a", "account-a", "role_only");

  unsubscribe();
  assert.equal(notificationPrivacyKey("https://api-a", "account-a"), '["https://api-a","account-a"]');
  assert.deepEqual(received, ["role_only"]);
});

test("native full previews are bounded to the lock-screen preview budget", () => {
  const value = `${"消息".repeat(90)}🙂`;
  const preview = truncateNotificationPreview(value);
  assert.equal(Array.from(preview).length, 80);
  assert.equal(preview.endsWith("🙂"), false);
});

test("a published privacy level wins over an older fetch response", async () => {
  assert.equal(typeof notificationPrivacy.createNotificationPrivacyRequestFence, "function");

  let currentLevel = "off";
  const unsubscribe = subscribeNotificationPrivacy("https://api-race", "account-race", (level) => {
    currentLevel = level;
  });
  const requestFence = notificationPrivacy.createNotificationPrivacyRequestFence(
    "https://api-race",
    "account-race",
  );
  let resolveFetch;
  const staleFetch = new Promise((resolve) => { resolveFetch = resolve; });
  const applyFetch = staleFetch.then((level) => requestFence.apply(level, (nextLevel) => {
    currentLevel = nextLevel;
  }));

  publishNotificationPrivacy("https://api-race", "account-race", "full_preview");
  resolveFetch("role_only");

  assert.equal(await applyFetch, false);
  assert.equal(currentLevel, "full_preview");
  unsubscribe();
});
