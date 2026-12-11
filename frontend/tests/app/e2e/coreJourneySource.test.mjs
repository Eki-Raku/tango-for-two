import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const FRONTEND_ROOT = new URL("../../../", import.meta.url);

async function read(relativePath) {
  if (relativePath === "e2e/core-journey.mjs") {
    return readSourceFamily(new URL(`../../../${relativePath}`, import.meta.url), "utf8");
  }
  return readFile(new URL(relativePath, FRONTEND_ROOT), "utf8");
}

test("Core Journey runs real Game APIs without browser route fulfillment", async () => {
  const [fixture, accessibility, journey] = await Promise.all([
    read("e2e/core-journey-fixture.mjs"),
    read("e2e/core-journey-a11y.mjs"),
    read("e2e/core-journey.mjs"),
  ]);
  const source = `${fixture}\n${accessibility}\n${journey}`;

  assert.doesNotMatch(source, /\bpage\.route\s*\(/);
  assert.doesNotMatch(source, /\bcontext\.route\s*\(/);
  assert.doesNotMatch(source, /\broute\.fulfill\s*\(/);
  assert.match(fixture, /\$\{backendUrl\}\/api\$\{apiPath\}/);
  assert.match(source, /gameApi\(page,\s*"\/auth\/profile"/);
  assert.match(source, /gameApi\(page,\s*"\/chat\/history"/);
  assert.match(source, /\/api\/events\/stream/);
});

test("Core Journey browser process never receives infrastructure secrets", async () => {
  const [fixture, journey] = await Promise.all([
    read("e2e/core-journey-fixture.mjs"),
    read("e2e/core-journey.mjs"),
  ]);
  const source = `${fixture}\n${journey}`;

  for (const forbiddenName of [
    "T2_CORE_JOURNEY_PROVIDER_TOKEN",
    "T2_CORE_JOURNEY_LAUNCH_TOKEN",
    "GAME_TEST_DB_PASSWORD",
    "JWT_SECRET_KEY",
    "VITE_SETTINGS_AES_KEY",
  ]) {
    assert.doesNotMatch(source, new RegExp(forbiddenName));
  }
});

test("Core Journey declares desktop and mobile journeys plus sanitized artifacts", async () => {
  const [fixture, journey] = await Promise.all([
    read("e2e/core-journey-fixture.mjs"),
    read("e2e/core-journey.mjs"),
  ]);
  const source = `${fixture}\n${journey}`;

  assert.match(source, /name:\s*"desktop"/);
  assert.match(source, /name:\s*"mobile"/);
  assert.match(source, /runAccountJourney/);
  assert.match(source, /writeSanitizedArtifacts/);
  assert.match(source, /artifactPrefix = "core-journey"/);
  assert.match(source, /`\$\{normalizedPrefix\}-result\.json`/);
  assert.match(source, /`\$\{normalizedPrefix\}-trace\.json`/);
});

test("Core Journey uses a WCAG scanner rather than source-only accessibility checks", async () => {
  const accessibility = await read("e2e/core-journey-a11y.mjs");

  assert.match(accessibility, /@axe-core\/playwright/);
  assert.match(accessibility, /new AxeBuilder/);
  assert.match(accessibility, /wcag2a/);
  assert.match(accessibility, /wcag2aa/);
  assert.match(accessibility, /label\.getAttribute\("aria-label"\)/);
});

test("Core Journey scans and captures authentication pages before credentials are submitted", async () => {
  const [fixture, journey] = await Promise.all([
    read("e2e/core-journey-fixture.mjs"),
    read("e2e/core-journey.mjs"),
  ]);

  assert.match(fixture, /beforeSubmit/);
  assert.match(journey, /pageName:\s*"register"/);
  assert.match(journey, /pageName:\s*"login"/);
  assert.match(journey, /assertCoreJourneyAccessibility/);
});

test("Core Journey opens unresolved chat recovery after relationship lifecycle", async () => {
  const journey = await read("e2e/core-journey.mjs");

  const lifecycleIndex = journey.indexOf("`${journey.name}:relationship-lifecycle`");
  const readyMarkerIndex = journey.indexOf("`${journey.name}:chat-reply-recovery-fixture`");
  const recoveryIndex = journey.indexOf("`${journey.name}:chat-reply-recovery`");
  const criticalIndex = journey.indexOf("`${journey.name}:critical-pages`");
  assert.ok(lifecycleIndex >= 0 && readyMarkerIndex > lifecycleIndex, "fixture readiness must follow relationship lifecycle");
  assert.ok(recoveryIndex > readyMarkerIndex, "chat recovery must wait for the fixture handshake");
  assert.match(
    journey,
    /`recovery-ready-\$\{journeyName\}-\$\{normalizedRoleId\}`/,
  );
  assert.match(
    journey,
    /requestChatReplyRecoveryFixture\(journey\.name,\s*role\.roleId\)/,
  );
  assert.ok(criticalIndex > recoveryIndex, "critical pages must retain the unresolved task");
  assert.match(journey, /task\.task_type\s*===\s*"chat_reply"/);
  assert.match(journey, /`\$\{roleName\}的回复未完成`/);
  assert.match(journey, /name:\s*"取消",\s*exact:\s*true/);
  assert.match(journey, /chat_reply_task_id:\s*chatRecovery\.taskId/);
  assert.match(journey, /chat_reply_message_id:\s*chatRecovery\.messageId/);
});

test("Core Journey verifies irreversible intimacy enable and proactive pause through the real UI", async () => {
  const journey = await read("e2e/core-journey.mjs");

  const worldIndex = journey.indexOf("`${journey.name}:world-proactive`");
  const lifecycleIndex = journey.indexOf("`${journey.name}:relationship-lifecycle`");
  assert.ok(lifecycleIndex > worldIndex, "relationship lifecycle must follow delivered proactive contact");
  assert.match(journey, /getByRole\("switch",\s*\{\s*name:\s*"是否允许形成亲密关系"\s*\}\)/);
  assert.match(journey, /name:\s*"允许形成亲密关系？"/);
  assert.match(journey, /lockedIntimacySwitch\.isDisabled\(\)/);
  assert.doesNotMatch(journey, /name:\s*`结束与\$\{roleName\}的亲密关系？`/);
  assert.match(journey, /name:\s*`暂停\$\{roleName\}的主动联系？`/);
  assert.match(journey, /"关系保持不变"/);
  assert.match(journey, /getByRole\("switch",\s*\{\s*name:\s*"允许主动联系"\s*\}\)/);
  assert.match(journey, /title\s*===\s*`已暂停\$\{roleName\}的主动联系`/);
  assert.match(journey, /pause_proactive_task_id:\s*relationshipLifecycle\.pauseTaskId/);
  assert.match(journey, /"保留全部历史"/);
  assert.match(journey, /"暂停主动联系"/);
  assert.match(journey, /pageName:\s*"pause-proactive-preview"/);
  assert.match(journey, /label:\s*`\$\{journeyName\}:pause-proactive-preview`/);
  assert.match(journey, /locator:\s*pauseDialog/);
  assert.match(journey, /maskSensitive:\s*false/);
});

test("frontend package exposes the Core Journey command", async () => {
  const packageJson = JSON.parse(await read("package.json"));

  assert.equal(
    packageJson.scripts["test:e2e:core-journey"],
    "node e2e/core-journey.mjs",
  );
});

test("Core Journey tolerates transient optimistic reconciliation but rejects final duplicates", async () => {
  const journey = await read("e2e/core-journey.mjs");

  assert.match(
    journey,
    /\(count\)\s*=>\s*count\s*>=\s*userCountBefore\s*\+\s*1/,
  );
  assert.match(journey, /user message durable acknowledgement/);
  assert.match(journey, /data-delivery-state/);
  assert.match(journey, /data-message-job-id/);
  assert.match(journey, /retry job durable acknowledgement/);
  assert.match(journey, /assistant'\]\[data-message-job-id=/);
  assert.match(journey, /optimistic user message exit/);
  assert.match(journey, /retry must not duplicate the user message/);
  assert.match(
    journey,
    /userCountAfter\s*!==\s*1/,
  );
});

test("Core Journey allows the durable failed-state reconciliation window", async () => {
  const journey = await read("e2e/core-journey.mjs");

  assert.match(
    journey,
    /failedAction\.waitFor\(\{\s*state:\s*"visible",\s*timeout:\s*55_000\s*\}\)/,
  );
  assert.match(
    journey,
    /label:\s*"assistant message delivered",[\s\S]*?timeoutMs:\s*180_000/,
  );
});

test("Core Journey retries timeline-busy memory sync without dashboard hot polling", async () => {
  const journey = await read("e2e/core-journey.mjs");

  assert.match(journey, /label:\s*"memory synchronization"/);
  assert.match(journey, /intervalMs:\s*750/);
  assert.match(journey, /syncResult\?\.status\s*===\s*"error"/);
});

test("Core Journey observes derived world state without hot polling", async () => {
  const journey = await read("e2e/core-journey.mjs");

  assert.match(
    journey,
    /label:\s*"next-day schedule",\s*timeoutMs:\s*60_000,\s*intervalMs:\s*750/,
  );
  assert.match(
    journey,
    /label:\s*"next-day event plan",\s*timeoutMs:\s*60_000,\s*intervalMs:\s*750/,
  );
  assert.match(
    journey,
    /label:\s*"current-day event plan",\s*timeoutMs:\s*60_000,\s*intervalMs:\s*750/,
  );
});

test("Core Journey waits for a stable connected composer after timeline navigation", async () => {
  const journey = await read("e2e/core-journey.mjs");

  const waitForChatSurface = journey.slice(
    journey.indexOf("async function waitForChatSurface"),
    journey.indexOf("async function sendMessage"),
  );
  assert.match(
    waitForChatSurface,
    /\.chat-role-notch\[data-role-connected='true'\]/,
  );
  assert.match(waitForChatSurface, /filter\(\{\s*hasText:\s*roleName\s*\}\)/);
  assert.doesNotMatch(waitForChatSurface, /getByRole\("heading"/);
  assert.match(waitForChatSurface, /chat composer ready/);
  assert.match(journey, /send control ready/);
  assert.match(journey, /"COMPOSER"/);
  assert.match(journey, /INPUT_ENABLED_/);
});

test("Core Journey proves history reload with the durable assistant identity", async () => {
  const journey = await read("e2e/core-journey.mjs");

  assert.match(journey, /durableAssistantId/);
  assert.match(journey, /data-message-id='\$\{durableAssistantId\}'/);
  assert.match(journey, /HISTORY_RELOAD_ASSISTANT_MISSING/);
  assert.doesNotMatch(
    journey,
    /data-message-role='assistant'\]\[data-message-source='history'/,
  );
});
