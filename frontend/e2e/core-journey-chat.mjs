import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ARTIFACT_DIR, ensureArtifactDirectory, installCoreObservers, pollUntil, gameApi } from "./core-journey-fixture.mjs";
import { assertCoreJourneyAccessibility, captureCriticalPage } from "./core-journey-a11y.mjs";
import { asArray, positiveInteger } from "./core-journey-helpers.mjs";

const SSE_ENDPOINT_PATH = "/api/events/stream";

export async function requestChatReplyRecoveryFixture(journeyName, roleId) {
  assert.match(journeyName, /^(desktop|mobile)$/);
  const normalizedRoleId = positiveInteger(roleId, "chat recovery fixture role id");
  await ensureArtifactDirectory();
  await writeFile(
    join(ARTIFACT_DIR, `recovery-ready-${journeyName}-${normalizedRoleId}`),
    "ready\n",
    { encoding: "utf8", mode: 0o600 },
  );
}

export async function waitForAgeSafetyFixture(journeyName, roleId) {
  assert.match(journeyName, /^(desktop|mobile)$/);
  const normalizedRoleId = positiveInteger(roleId, "age safety fixture role id");
  await ensureArtifactDirectory();
  await writeFile(
    join(ARTIFACT_DIR, `age-request-${journeyName}-${normalizedRoleId}`),
    "ready\n",
    { encoding: "utf8", mode: 0o600 },
  );
  const markerPath = join(
    ARTIFACT_DIR,
    `age-confirmed-${journeyName}-${normalizedRoleId}`,
  );
  await pollUntil(
    async () => {
      try {
        await access(markerPath);
        return true;
      } catch {
        return false;
      }
    },
    Boolean,
    { label: "adult age fixture committed", timeoutMs: 20_000, intervalMs: 100 },
  );
}

export async function createObservedContext(browser, viewport) {
  const context = await browser.newContext({
    viewport,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const network = { sseRequestSeen: false };
  context.on("request", (request) => {
    try {
      if (new URL(request.url()).pathname === SSE_ENDPOINT_PATH) {
        network.sseRequestSeen = true;
      }
    } catch {
      // Browser requests are always absolute; malformed extension requests are
      // unrelated to the Core Journey and remain outside the artifact stream.
    }
  });
  await installCoreObservers(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return { context, page, network };
}

export async function waitForSseConnection(page, network) {
  await pollUntil(
    async () => ({
      requestSeen: network.sseRequestSeen,
      states: await page.evaluate(() => window.__gameCoreSseStates || []),
    }),
    ({ requestSeen, states }) => (
      requestSeen
      && states.some((state) => state.connected === true)
    ),
    { label: "authenticated SSE connection", timeoutMs: 30_000, intervalMs: 120 },
  );
}

export async function exerciseSseReconnect(page, context) {
  await context.setOffline(true);
  await pollUntil(
    () => page.evaluate(() => window.__gameCoreSseStates || []),
    (states) => states.some(
      (state) => state.connected === false || state.reconnecting === true,
    ),
    { label: "SSE offline transition", timeoutMs: 20_000, intervalMs: 150 },
  );
  await context.setOffline(false);
  await pollUntil(
    () => page.evaluate(() => window.__gameCoreSseStates || []),
    (states) => {
      const lastConnectedIndex = states.findLastIndex((state) => state.connected === true);
      const lastDisconnectedIndex = states.findLastIndex(
        (state) => state.connected === false || state.reconnecting === true,
      );
      return lastConnectedIndex > lastDisconnectedIndex;
    },
    { label: "SSE reconnect", timeoutMs: 30_000, intervalMs: 150 },
  );
}

export async function createRoleThroughWorkshop(page, {
  origin,
  roleName,
}) {
  // 现行工坊：名字与作品 → 确认设定 → 选择初始记忆 → 创建；创建后工坊自动设为当前角色并进入聊天。
  await page.goto(`${origin}/workshop`, { waitUntil: "domcontentloaded" });
  // 注册后首次进入会播放账号过场遮罩，收起前点击会被拦截，收起后页面会重新挂载表单。
  await page.locator(".t2-shutter:not([hidden])").waitFor({ state: "hidden", timeout: 30_000 });
  await page.getByRole("heading", { name: "你想和谁对话？" }).waitFor({ timeout: 30_000 });
  await page.getByPlaceholder("输入角色名字").fill(roleName);
  await page.getByPlaceholder("输入作品名称").fill("合成作品");
  await page.getByRole("button", { name: "生成角色设定" }).click();

  await page.getByRole("heading", { name: "确认角色设定", exact: true }).waitFor({
    timeout: 60_000,
  });
  await page.getByRole("button", { name: "生成初始记忆" }).click();
  await page.getByRole("heading", { name: "选择初始记忆", exact: true }).waitFor({
    timeout: 60_000,
  });

  // 手机端右栏堆叠在记忆墙下方，无需切换标签页。
  const avatarChoice = page.getByRole("radiogroup", { name: "生成角色画像" });
  await avatarChoice.getByRole("button", { name: "自动生成" }).click();
  await page.getByRole("button", { name: "创建角色", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/chat", {
    timeout: 30_000,
  });

  const role = await pollUntil(
    () => gameApi(page, "/role/list"),
    (roles) => asArray(roles).some((item) => item.role_name === roleName),
    { label: "created role", timeoutMs: 20_000, intervalMs: 120 },
  ).then((roles) => asArray(roles).find((item) => item.role_name === roleName));
  const roleId = positiveInteger(role?.role_id, "created role id");

  // 后续旅程验证主动分享，先显式开启角色偏好和当前世界的分享能力。
  const preferences = await gameApi(page, `/proactive/preferences?role_id=${roleId}`);
  await gameApi(page, "/proactive/preferences", {
    method: "PUT", body: { ...preferences, enabled: true },
  });
  const sharing = await gameApi(page, `/proactive/sharing-capability?role_id=${roleId}`);
  await gameApi(page, "/proactive/sharing-capability", {
    method: "PUT", body: { role_id: roleId, enabled: true, lineage_id: sharing.lineage_id },
  });

  await pollUntil(
    () => gameApi(page, "/system/config", {
      method: "POST",
      body: {},
    }),
    (config) => Number(config?.role_id) === roleId,
    { label: "role UI activation", timeoutMs: 15_000, intervalMs: 120 },
  );

  const avatarTask = await pollUntil(
    () => gameApi(page, `/role/avatar/generate/status?role_id=${roleId}`),
    (tasks) => asArray(tasks).some(
      (task) => Number(task.role_id) === roleId && task.state === "succeeded",
    ),
    { label: "avatar generation", timeoutMs: 60_000, intervalMs: 750 },
  ).then((tasks) => asArray(tasks).find((task) => Number(task.role_id) === roleId));
  assert.equal(avatarTask?.state, "succeeded");
  return { roleId, avatarStatus: avatarTask.state };
}

export async function waitForChatSurface(page, roleName) {
  let connectedRole;
  let composer;
  try {
    connectedRole = page.locator(
      ".chat-role-notch[data-role-connected='true']",
    ).filter({ hasText: roleName });
    composer = page.getByLabel("聊天输入");
    await pollUntil(
      async () => ({
        connected: await connectedRole.count(),
        composerEnabled: await composer.isEnabled().catch(() => false),
      }),
      ({ connected, composerEnabled }) => connected === 1 && composerEnabled,
      { label: "chat composer ready", timeoutMs: 30_000, intervalMs: 100 },
    );
    await page.locator(".t2-shutter:not([hidden])").waitFor({ state: "hidden", timeout: 30_000 });
  } catch (error) {
    const [connectedCount, composerCount, composerEnabled] = await Promise.all([
      connectedRole?.count().catch(() => 0) ?? 0,
      composer?.count().catch(() => 0) ?? 0,
      composer?.isEnabled().catch(() => false) ?? false,
    ]);
    error.coreJourneyCode = [
      "CHAT_SURFACE",
      `CONNECTED_${connectedCount}`,
      `COMPOSERS_${composerCount}`,
      `COMPOSER_ENABLED_${composerEnabled ? 1 : 0}`,
    ].join("_");
    throw error;
  }
}

export async function sendMessage(page, {
  roleName,
  message,
  assistantCountBefore,
  retry,
}) {
  let sendStatus = 0;
  let nextBusyRetryAt = 0;
  const onSendResponse = (response) => {
    if (new URL(response.url()).pathname === "/api/chat/send") sendStatus = response.status();
  };
  page.on("response", onSendResponse);
  const userMessages = page.getByLabel("你说");
  const userCountBefore = await userMessages.count();
  const baselineJobIds = new Set(await page
    .locator("[data-message-role='user'][data-message-job-id]")
    .evaluateAll((elements) => elements
      .map((element) => element.getAttribute("data-message-job-id"))
      .filter(Boolean)));
  const composer = page.getByLabel("聊天输入");
  const sendControl = page.getByRole("button", { name: "发送", exact: true });
  try {
    await composer.fill(message);
    await pollUntil(
      async () => ({
        valueMatches: await composer.inputValue().then((value) => value === message).catch(() => false),
        sendEnabled: await sendControl.isEnabled().catch(() => false),
      }),
      ({ valueMatches, sendEnabled }) => valueMatches && sendEnabled,
      { label: "send control ready", timeoutMs: 15_000, intervalMs: 75 },
    );
    await sendControl.click();
  } catch (error) {
    page.off("response", onSendResponse);
    const [composerCount, composerEnabled, composerValue, sendCount, sendEnabled] = await Promise.all([
      composer.count().catch(() => 0),
      composer.isEnabled().catch(() => false),
      composer.inputValue().catch(() => ""),
      sendControl.count().catch(() => 0),
      sendControl.isEnabled().catch(() => false),
    ]);
    error.coreJourneyCode = [
      "COMPOSER",
      `INPUTS_${composerCount}`,
      `INPUT_ENABLED_${composerEnabled ? 1 : 0}`,
      `VALUE_LENGTH_${composerValue.length}`,
      `SEND_CONTROLS_${sendCount}`,
      `SEND_ENABLED_${sendEnabled ? 1 : 0}`,
    ].join("_");
    throw error;
  }
  await pollUntil(
    () => userMessages.count(),
    (count) => count >= userCountBefore + 1,
    { label: "user message rendered", timeoutMs: 15_000, intervalMs: 100 },
  );
  const currentUserRows = page.locator("[data-message-role='user']");
  const readDurableAck = () => currentUserRows.evaluateAll((elements, excludedJobIds) => (
    elements
      .map((element) => ({
        id: element.getAttribute("data-message-id"),
        jobId: element.getAttribute("data-message-job-id"),
        state: element.getAttribute("data-delivery-state"),
      }))
      .find(({ id, jobId, state }) => (
        /^\d+$/.test(String(id || ""))
        && /^\d+$/.test(String(jobId || ""))
        && state === "sent"
        && !excludedJobIds.includes(String(jobId))
      ))
  ), Array.from(baselineJobIds));
  let replyJobId = "";
  try {
    const durableAck = await pollUntil(
      async () => {
        const ack = await readDurableAck();
        if (!ack && sendStatus === 409 && Date.now() >= nextBusyRetryAt) {
          const failedRow = page.locator("[data-message-role='user'][data-delivery-state='failed']").filter({ hasText: message });
          if (await failedRow.count()) {
            sendStatus = 0;
            nextBusyRetryAt = Date.now() + 1000;
            await failedRow.getByRole("button", { name: /处理(?:回复|发送)失败的消息/ }).click();
            await page.getByRole("button", { name: /(?:重试回复|重新发送)/ }).click();
          }
        }
        return ack;
      },
      Boolean,
      {
        label: "user message durable acknowledgement",
        // 入队前可能重建已失效的当日日程，覆盖现行 120 秒出站总预算。
        timeoutMs: 180_000,
        intervalMs: 100,
      },
    );
    replyJobId = String(durableAck.jobId);
  } catch (error) {
    const rows = await page.locator("[data-message-role='user']").evaluateAll(
      (elements) => elements.map((element) => ({
        numeric: /^\d+$/.test(element.getAttribute("data-message-id") || ""),
        numericJob: /^[1-9]\d*$/.test(element.getAttribute("data-message-job-id") || ""),
        state: element.getAttribute("data-delivery-state") || "missing",
      })),
    );
    const states = rows.map((row) => row.state).join("-").replace(/[^a-z-]/g, "") || "none";
    const numericCount = rows.filter((row) => row.numeric).length;
    const numericJobCount = rows.filter((row) => row.numericJob).length;
    error.coreJourneyCode = `DURABLE_ACK_ROWS_${rows.length}_NUMERIC_${numericCount}_JOBS_${numericJobCount}_STATES_${states}`.toUpperCase();
    throw error;
  } finally {
    page.off("response", onSendResponse);
  }

  if (retry) {
    baselineJobIds.add(replyJobId);
    const failedAction = page.getByRole("button", {
      name: /处理(?:回复|发送)失败的消息/,
    });
    await failedAction.waitFor({ state: "visible", timeout: 55_000 });
    await failedAction.click();
    await page.getByRole("button", { name: /(?:重试回复|重新发送)/ }).click();
    replyJobId = String(await pollUntil(
      readDurableAck,
      (ack) => Boolean(ack && String(ack.jobId) !== replyJobId),
      {
        label: "retry job durable acknowledgement",
        timeoutMs: 15_000,
        intervalMs: 100,
      },
    ).then((ack) => ack?.jobId));
  }

  const assistantMessages = page.locator(
    `[data-message-role='assistant'][data-message-job-id='${replyJobId}']`,
  );
  try {
    await pollUntil(
      () => assistantMessages.count(),
      (count) => count > 0,
      {
        label: "assistant message delivered",
        // 日程等时间线工作可能先占用 120 秒预算；回复仍须按任务 ID 实际送达。
        timeoutMs: 180_000,
        intervalMs: 120,
      },
    );
  } catch (error) {
    const assistantCountAfter = await assistantMessages.count();
    const durableUserCount = await page
      .locator("[data-message-role='user'][data-delivery-state='sent']")
      .count();
    error.coreJourneyCode = [
      "ASSISTANT_TIMEOUT",
      `BEFORE_${assistantCountBefore}`,
      `AFTER_${assistantCountAfter}`,
      `USERS_${durableUserCount}`,
    ].join("_");
    throw error;
  }
  const currentMessageRows = page
    .locator("[data-message-role='user']")
    .filter({ hasText: message });
  const userCountAfter = await pollUntil(
    () => currentMessageRows.count(),
    (count) => count === 1,
    {
      label: "optimistic user message exit",
      timeoutMs: 3_000,
      intervalMs: 50,
    },
  ).catch(() => currentMessageRows.count());
  if (userCountAfter !== 1) {
    const coreJourneyCode = [
      "USER_COUNT",
      "CURRENT_MESSAGE",
      `AFTER_${userCountAfter}`,
      `ASSISTANTS_${await assistantMessages.count()}`,
    ].join("_");
    throw Object.assign(new Error("retry must not duplicate the user message"), { coreJourneyCode });
  }
}

export async function exerciseChatReplyRecovery(page, {
  origin,
  roleId,
  roleName,
  journeyName,
}) {
  const report = await pollUntil(
    () => gameApi(page, "/tasks"),
    (payload) => asArray(payload?.tasks).some((task) => (
      task.task_type === "chat_reply"
      && Number(task.role_id) === roleId
      && task.status === "failed"
      && task.title === `${roleName}的回复未完成`
    )),
    {
      label: "unresolved chat reply task center projection",
      timeoutMs: 20_000,
      intervalMs: 120,
    },
  );
  const task = asArray(report.tasks).find((item) => (
    item.task_type === "chat_reply"
    && Number(item.role_id) === roleId
    && item.status === "failed"
  ));
  const taskId = positiveInteger(task?.task_id, "chat reply task id");
  const destination = new URL(String(task?.destination || ""), origin);
  assert.equal(destination.pathname, "/chat");
  assert.equal(positiveInteger(destination.searchParams.get("role_id"), "chat recovery role id"), roleId);
  const messageId = positiveInteger(
    destination.searchParams.get("failed_message_id"),
    "chat reply message id",
  );

  await page.goto(`${origin}/tasks`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "任务", exact: true }).waitFor({ timeout: 30_000 });
  const taskCard = page.locator("article").filter({
    has: page.getByRole("heading", { name: `${roleName}的回复未完成`, exact: true }),
  });
  await pollUntil(
    async () => {
      if (await taskCard.isVisible().catch(() => false)) return true;
      const refreshButton = page.getByRole("button", { name: "刷新", exact: true });
      if (
        await refreshButton.isVisible().catch(() => false)
        && await refreshButton.isEnabled().catch(() => false)
      ) {
        await refreshButton.click();
      }
      return false;
    },
    Boolean,
    {
      label: "chat reply recovery task card",
      timeoutMs: 30_000,
      intervalMs: 250,
    },
  );
  const recoveryLink = taskCard.getByRole("link", { name: "前往恢复", exact: true });
  assert.equal(await recoveryLink.getAttribute("href"), task.destination);
  await recoveryLink.click();
  await page.waitForURL((url) => url.pathname === "/chat");
  const recoveryDialog = page.getByRole("dialog", {
    name: "暂时未收到回复",
  });
  try {
    await recoveryDialog.waitFor({ state: "visible", timeout: 30_000 });
  } catch (error) {
    const messageRow = page.locator(`[data-message-id='${messageId}']`);
    const [rowCount, domState, history] = await Promise.all([
      messageRow.count().catch(() => 0),
      messageRow.getAttribute("data-delivery-state").catch(() => null),
      gameApi(page, "/chat/history", {
        method: "POST",
        body: { role_id: roleId, limit: 100 },
      }).catch(() => []),
    ]);
    const apiMessage = asArray(history).find((item) => Number(item.id) === messageId);
    error.coreJourneyCode = [
      "CHAT_REPLY_RECOVERY_DIALOG",
      `ROWS_${rowCount}`,
      `DOM_${String(domState || "missing").toUpperCase()}`,
      `API_${String(apiMessage?.delivery_state || "missing").toUpperCase()}`,
    ].join("_");
    throw error;
  }
  await recoveryDialog.getByRole("button", { name: "重试回复", exact: true }).waitFor();
  await page.waitForURL((url) => url.pathname === "/chat" && url.search === "");
  await assertCoreJourneyAccessibility(page, {
    label: `${journeyName}:chat-reply-recovery`,
  });
  await captureCriticalPage(page, {
    journey: journeyName,
    pageName: "chat-reply-recovery",
    locator: recoveryDialog,
    maskSensitive: false,
  });
  await recoveryDialog.getByRole("button", { name: "取消", exact: true }).click();
  await recoveryDialog.waitFor({ state: "hidden" });

  const after = await gameApi(page, "/tasks");
  assert.equal(
    asArray(after?.tasks).some((item) => (
      item.task_type === "chat_reply"
      && Number(item.task_id) === taskId
      && Number(item.role_id) === roleId
      && item.status === "failed"
    )),
    true,
    "closing the dialog must keep the unresolved task",
  );
  return { taskId, messageId };
}
