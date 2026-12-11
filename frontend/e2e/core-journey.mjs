import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { chromium } from "playwright";

import {
  ARTIFACT_DIR,
  RUN_ID,
  createStepRecorder,
  ensureArtifactDirectory,
  installCoreObservers,
  locateRoleCardControls,
  localDate,
  loginAccount,
  pollUntil,
  registerAccount,
  startFrontend,
  stopFrontend,
  waitForProvisionedAccount,
  writeSanitizedArtifacts,
  gameApi,
} from "./core-journey-fixture.mjs";
import {
  assertCoreJourneyAccessibility,
  captureCriticalPage,
} from "./core-journey-a11y.mjs";
import { asArray, positiveInteger, withCoreJourneyCode } from "./core-journey-helpers.mjs";
import { createObservedContext, createRoleThroughWorkshop, exerciseChatReplyRecovery, exerciseSseReconnect, requestChatReplyRecoveryFixture, sendMessage, waitForAgeSafetyFixture, waitForChatSurface, waitForSseConnection } from "./core-journey-chat.mjs";
import { exerciseRelationshipLifecycle, materializeMemoryAndDiary, materializeWorldStateAndProactive, verifyCriticalPages } from "./core-journey-domain.mjs";

const SSE_ENDPOINT_PATH = "/api/events/stream";
const JOURNEYS = [
  {
    name: "desktop",
    viewport: { width: 1440, height: 900 },
    exerciseRetry: true,
  },
  {
    name: "mobile",
    viewport: { width: 390, height: 844 },
    exerciseRetry: false,
  },
];

function syntheticIdentity(journeyName) {
  const stem = `${RUN_ID}-${journeyName}`;
  return {
    email: `core-journey-${stem}@example.test`,
    nickname: `Core ${journeyName}`,
    roleName: `星弦-${stem.slice(0, 18)}`,
    firstMessage: `core-${stem}-first`,
    secondMessage: `core-${stem}-second`,
  };
}





































export async function runAccountJourney({
  browser,
  origin,
  journey,
  recorder,
}) {
  const identity = syntheticIdentity(journey.name);
  const registration = await createObservedContext(browser, journey.viewport);
  let profile;
  let role;
  try {
    profile = await recorder.run(`${journey.name}:register`, () => registerAccount(
      registration.page,
      {
        origin,
        email: identity.email,
        nickname: identity.nickname,
        beforeSubmit: async (page) => {
          await assertCoreJourneyAccessibility(page, {
            label: `${journey.name}:register`,
          });
          await captureCriticalPage(page, {
            journey: journey.name,
            pageName: "register",
          });
        },
      },
    ));
    await recorder.run(`${journey.name}:provider-ready`, () => (
      waitForProvisionedAccount(registration.page)
    ));
    role = await recorder.run(`${journey.name}:workshop-avatar`, () => (
      createRoleThroughWorkshop(registration.page, {
        origin,
        roleName: identity.roleName,
      })
    ));
  } finally {
    await registration.context.close();
  }

  const authenticated = await createObservedContext(browser, journey.viewport);
  try {
    await recorder.run(`${journey.name}:login`, () => loginAccount(
      authenticated.page,
      {
        origin,
        email: identity.email,
        beforeSubmit: async (page) => {
          await assertCoreJourneyAccessibility(page, {
            label: `${journey.name}:login`,
          });
          await captureCriticalPage(page, {
            journey: journey.name,
            pageName: "login",
          });
        },
      },
    ));
    await recorder.run(`${journey.name}:chat-ready`, () => (
      waitForChatSurface(authenticated.page, identity.roleName)
    ));
    await recorder.run(`${journey.name}:sse-connect`, () => (
      waitForSseConnection(authenticated.page, authenticated.network)
    ));

    await recorder.run(`${journey.name}:chat-retry`, async () => {
      const assistantCount = await authenticated.page
        .getByLabel(`${identity.roleName}说`)
        .count();
      await sendMessage(authenticated.page, {
        roleName: identity.roleName,
        message: identity.firstMessage,
        assistantCountBefore: assistantCount,
        retry: journey.exerciseRetry,
      });
    });
    await recorder.run(`${journey.name}:chat-followup`, async () => {
      const assistantCount = await authenticated.page
        .getByLabel(`${identity.roleName}说`)
        .count();
      await sendMessage(authenticated.page, {
        roleName: identity.roleName,
        message: identity.secondMessage,
        assistantCountBefore: assistantCount,
        retry: false,
      });
    });

    await recorder.run(`${journey.name}:history-reload`, async () => {
      let durableAssistantId;
      try {
        durableAssistantId = await authenticated.page
          .locator("[data-message-role='assistant'][data-message-id]")
          .last()
          .getAttribute("data-message-id");
      } catch (error) {
        const [assistantRows, userRows] = await Promise.all([
          authenticated.page.locator("[data-message-role='assistant'][data-message-id]").count(),
          authenticated.page.locator("[data-message-role='user'][data-message-id]").count(),
        ]);
        error.coreJourneyCode = `PRE_RELOAD_ROWS_ASSISTANT_${assistantRows}_USER_${userRows}`;
        throw error;
      }
      assert.match(String(durableAssistantId || ""), /^\d+$/);
      await authenticated.page.reload({ waitUntil: "domcontentloaded" });
      await waitForChatSurface(authenticated.page, identity.roleName);
      try {
        await authenticated.page
          .locator(`[data-message-role='assistant'][data-message-id='${durableAssistantId}']`)
          .waitFor({ timeout: 30_000 });
      } catch (error) {
        error.coreJourneyCode = "HISTORY_RELOAD_ASSISTANT_MISSING";
        throw error;
      }
    });
    await recorder.run(`${journey.name}:sse-reconnect`, () => (
      exerciseSseReconnect(authenticated.page, authenticated.context)
    ));

    const memory = await recorder.run(`${journey.name}:memory-diary`, () => (
      materializeMemoryAndDiary(authenticated.page, {
        roleId: role.roleId,
        roleName: identity.roleName,
      })
    ));
    const world = await recorder.run(`${journey.name}:world-proactive`, () => (
      materializeWorldStateAndProactive(authenticated.page, role.roleId)
    ));
    const relationshipLifecycle = await recorder.run(`${journey.name}:relationship-lifecycle`, async () => {
      await waitForAgeSafetyFixture(journey.name, role.roleId);
      return exerciseRelationshipLifecycle(authenticated.page, {
        origin,
        roleId: role.roleId,
        roleName: identity.roleName,
        mobile: journey.name === "mobile",
        journeyName: journey.name,
      });
    });
    const chapters = await gameApi(authenticated.page, `/chat/chapters?role_id=${role.roleId}`);
    const currentTimelineId = positiveInteger(chapters?.active?.id, "current timeline id");
    await recorder.run(`${journey.name}:chat-reply-recovery-fixture`, () => (
      requestChatReplyRecoveryFixture(journey.name, role.roleId)
    ));
    const chatRecovery = await recorder.run(`${journey.name}:chat-reply-recovery`, () => (
      exerciseChatReplyRecovery(authenticated.page, {
        origin,
        roleId: role.roleId,
        roleName: identity.roleName,
        journeyName: journey.name,
      })
    ));
    await recorder.run(`${journey.name}:critical-pages`, () => (
      verifyCriticalPages(authenticated.page, {
        origin,
        journeyName: journey.name,
        roleName: identity.roleName,
      })
    ));
    await recorder.run(`${journey.name}:schedule-recovered`, async () => {
      const month = world.nextDay.slice(0, 7);
      const today = await gameApi(authenticated.page, `/schedule/today?role_id=${role.roleId}`);
      const currentRun = today.schedule_date.slice(0, 7) === month
        ? await gameApi(authenticated.page, "/schedule/calendar/ensure", {
          method: "POST", body: { role_id: role.roleId, month },
        })
        : null;
      await pollUntil(
        async () => {
          const calendar = await gameApi(authenticated.page, `/schedule/calendar?role_id=${role.roleId}&month=${month}`);
          if (calendar?.status !== "ready" || Number(calendar.generation_version) < Number(currentRun?.generation_version ?? 1)) return null;
          return gameApi(authenticated.page, `/schedule/day?role_id=${role.roleId}&date=${world.nextDay}`);
        },
        (day) => day?.schedule?.status === "ready"
          && asArray(day.schedule?.blocks_json || day.schedule?.blocks).length > 0,
        {
          label: "active calendar and next-day schedule recovered before runtime shutdown",
          timeoutMs: 180_000,
          intervalMs: 750,
        },
      );
    });
    return {
      result: {
        name: journey.name,
        account_id: String(profile.user_id),
        role_id: role.roleId,
        avatar_status: role.avatarStatus,
        current_timeline_id: currentTimelineId,
        next_day: world.nextDay,
        schedule_version: world.scheduleVersion,
        event_plan_event_id: world.eventPlanEventId,
        event_plan_run_id: world.eventPlanRunId,
        schedule_fingerprint: world.scheduleFingerprint,
        proactive_event_id: world.proactiveEventId,
        pause_proactive_task_id: relationshipLifecycle.pauseTaskId,
        relationship_lifecycle_task_id: relationshipLifecycle.taskId,
        chat_reply_task_id: chatRecovery.taskId,
        chat_reply_message_id: chatRecovery.messageId,
        memory_short_term_count: memory.shortTermCount,
        diary_count: memory.diaryCount,
      },
      privateState: {
        ...authenticated,
        identity,
        roleId: role.roleId,
        chatRecovery,
      },
    };
  } catch (error) {
    await authenticated.context.close();
    throw error;
  }
}

async function assertAccountIsolation(states) {
  assert.equal(states.length, 2);
  const [first, second] = states;
  const firstHistory = await gameApi(first.page, "/chat/history", {
    method: "POST",
    body: { role_id: first.roleId, limit: 100 },
  });
  const secondHistory = await gameApi(second.page, "/chat/history", {
    method: "POST",
    body: { role_id: second.roleId, limit: 100 },
  });
  assert.equal(
    asArray(firstHistory).some((item) => (
      item.message === second.identity.firstMessage
      || item.message === second.identity.secondMessage
    )),
    false,
    "first account must not read second account history",
  );
  assert.equal(
    asArray(secondHistory).some((item) => (
      item.message === first.identity.firstMessage
      || item.message === first.identity.secondMessage
    )),
    false,
    "second account must not read first account history",
  );
  const [firstTasks, secondTasks] = await Promise.all([
    gameApi(first.page, "/tasks"),
    gameApi(second.page, "/tasks"),
  ]);
  const firstChatTasks = asArray(firstTasks?.tasks).filter((task) => task.task_type === "chat_reply");
  const secondChatTasks = asArray(secondTasks?.tasks).filter((task) => task.task_type === "chat_reply");
  assert.equal(firstChatTasks.length, 1);
  assert.equal(secondChatTasks.length, 1);
  assert.equal(Number(firstChatTasks[0].task_id), first.chatRecovery.taskId);
  assert.equal(Number(secondChatTasks[0].task_id), second.chatRecovery.taskId);
  assert.equal(Number(firstChatTasks[0].role_id), first.roleId);
  assert.equal(Number(secondChatTasks[0].role_id), second.roleId);
  assert.notEqual(Number(firstChatTasks[0].task_id), second.chatRecovery.taskId);
  assert.notEqual(Number(secondChatTasks[0].task_id), first.chatRecovery.taskId);
}

const recorder = createStepRecorder();
const privateStates = [];
let frontend;
let browser;
let browserLaunch;
let artifactResult;
let failure;
let shutdown;

function closeOwnedRuntime() {
  shutdown ??= Promise.allSettled([
    browserLaunch?.then((instance) => instance.close()),
    stopFrontend(frontend),
  ]);
  return shutdown;
}

// 外层超时直接通知本脚本，先关闭本轮浏览器和前端，避免仅终止 npm 父进程。
for (const [signal, code] of /** @type {const} */ ([["SIGTERM", 143], ["SIGINT", 130]])) {
  process.once(signal, async () => {
    await closeOwnedRuntime();
    process.exit(code);
  });
}

try {
  frontend = await recorder.run("runtime:frontend", () => startFrontend({
    onSpawn: (runtime) => { frontend = runtime; },
  }));
  browser = await recorder.run(
    "runtime:browser",
    () => {
      browserLaunch = chromium.launch({ headless: true });
      return browserLaunch;
    },
  );
  const journeys = [];
  for (const journey of JOURNEYS) {
    const completed = await runAccountJourney({
      browser,
      origin: frontend.origin,
      journey,
      recorder,
    });
    journeys.push(completed.result);
    privateStates.push(completed.privateState);
  }
  await recorder.run("cross-account:isolation", () => (
    assertAccountIsolation(privateStates)
  ));
  artifactResult = { run_id: RUN_ID, journeys };
  assert.equal(
    ARTIFACT_DIR.endsWith("core-journey-result.json"),
    false,
    "artifact directory must not alias core-journey-result.json",
  );
} catch (error) {
  failure = error;
  process.exitCode = 1;
} finally {
  if (/^[A-Z0-9_-]{1,160}$/.test(failure?.coreJourneyCode || "")) {
    recorder.steps.push({
      name: `diagnostic:${failure.coreJourneyCode}`,
      status: "failed",
      duration_ms: 0,
    });
  }
  for (const state of privateStates) {
    await state.context.close().catch(() => undefined);
  }
  await closeOwnedRuntime();
  await writeSanitizedArtifacts({
    steps: recorder.steps,
    result: artifactResult,
    failure,
  });
}

if (failure) {
  const safeCode = /^[A-Z0-9_-]{1,160}$/.test(failure.coreJourneyCode || "")
    ? ` (${failure.coreJourneyCode})`
    : "";
  throw new Error(`Core Journey failed; inspect sanitized step status${safeCode}`);
}
