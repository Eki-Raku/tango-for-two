import assert from "node:assert/strict";

import { gameApi, localDate, pollUntil } from "./core-journey-fixture.mjs";
import { assertCoreJourneyAccessibility, captureCriticalPage } from "./core-journey-a11y.mjs";
import { sendMessage, waitForChatSurface } from "./core-journey-chat.mjs";
import { asArray, positiveInteger, withCoreJourneyCode } from "./core-journey-helpers.mjs";

export async function materializeMemoryAndDiary(page, {
  roleId,
  roleName,
}) {
  const memoryAttempt = await pollUntil(
    async () => {
      const syncResult = await gameApi(page, "/memory/sync", {
        method: "POST",
        body: {
          role_id: roleId,
          companion_name: roleName,
          force: true,
        },
      });
      const dashboard = await gameApi(page, "/memory/dashboard", {
        method: "POST",
        body: { role_id: roleId },
      });
      return { syncResult, dashboard };
    },
    ({ syncResult, dashboard }) => (
      syncResult?.status === "error"
      || Number(dashboard?.stats?.short_term_count || 0) > 0
    ),
    { label: "memory synchronization", timeoutMs: 60_000, intervalMs: 750 },
  );
  assert.notEqual(memoryAttempt.syncResult?.status, "error", "memory synchronization must not fail");
  const memory = memoryAttempt.dashboard;

  const diaryAttempt = await pollUntil(
    async () => {
      const generationResult = await gameApi(page, "/memory/generate-diary", {
        method: "POST",
        body: {
          role_id: roleId,
          companion_name: roleName,
          force: true,
        },
      });
      const dashboard = await gameApi(page, "/memory/dashboard", {
        method: "POST",
        body: { role_id: roleId },
      });
      return { generationResult, dashboard };
    },
    ({ generationResult, dashboard }) => (
      generationResult?.status === "error"
      || Number(dashboard?.stats?.diary_count || 0) > 0
    ),
    { label: "diary generation", timeoutMs: 60_000, intervalMs: 750 },
  );
  assert.notEqual(diaryAttempt.generationResult?.status, "error", "diary generation must not fail");
  const withDiary = diaryAttempt.dashboard;
  return {
    shortTermCount: positiveInteger(
      memory.stats.short_term_count,
      "short-term memory count",
    ),
    diaryCount: positiveInteger(withDiary.stats.diary_count, "diary count"),
  };
}

export async function materializeWorldStateAndProactive(page, roleId) {
  const today = localDate();
  const nextDay = localDate(1);
  await gameApi(page, "/schedule/calendar/ensure", {
    method: "POST",
    body: { role_id: roleId, month: today.slice(0, 7) },
  });

  const nextDaySchedule = await pollUntil(
    () => gameApi(
      page,
      `/schedule/day?role_id=${roleId}&date=${nextDay}`,
    ),
    (day) => (
      day?.schedule?.status === "ready"
      && asArray(day.schedule?.blocks_json || day.schedule?.blocks).length > 0
    ),
    { label: "next-day schedule", timeoutMs: 60_000, intervalMs: 750 },
  );
  const scheduleVersion = positiveInteger(
    nextDaySchedule.schedule.generation_version,
    "next-day schedule version",
  );

  const nextDayPlan = await pollUntil(
    () => gameApi(page, "/event-pool/generate-next-day", {
      method: "POST", body: { role_id: roleId, plan_date: nextDay, force: true },
    }),
    (plan) => asArray(plan?.items).length > 0,
    { label: "next-day event plan", timeoutMs: 60_000, intervalMs: 750 },
  );
  const eventPlanEventId = positiveInteger(
    nextDayPlan.items[0]?.id,
    "next-day event plan event id",
  );
  const eventPlanRunId = String(nextDayPlan.items[0]?.plan_run_id || "");
  const scheduleFingerprint = String(
    nextDayPlan.items[0]?.schedule_fingerprint || "",
  );
  assert.match(eventPlanRunId, /^[a-f0-9]{24}$/);
  assert.match(scheduleFingerprint, /^[a-f0-9]{64}$/);

  await gameApi(page, `/schedule/today?role_id=${roleId}`);
  const currentPlan = await pollUntil(
    () => gameApi(page, "/event-pool/generate-next-day", {
      method: "POST",
      body: {
        role_id: roleId,
        plan_date: today,
        force: true,
      },
    }),
    (plan) => asArray(plan?.items).length > 0,
    {
      label: "current-day event plan",
      timeoutMs: 60_000,
      intervalMs: 750,
    },
  );
  assert.ok(asArray(currentPlan?.items).length > 0, "current-day event plan must exist");
  await gameApi(page, "/system/settings", {
    method: "POST",
    body: {
      proactive_enabled: true,
      event_driven_proactive_enabled: true,
    },
  });
  const proactive = await pollUntil(
    async () => {
      const delivered = await gameApi(page, `/proactive/events?role_id=${roleId}&statuses=fired`);
      const event = asArray(delivered.items)[0];
      if (event) return { triggered: true, event, history_id: event.history_id };
      return gameApi(page, "/proactive/trigger", {
        method: "POST", body: { role_id: roleId, force: true },
      });
    },
    (result) => {
      if (result?.triggered) return true;
      const retryableReason = String(result?.skip_reason || "");
      if ([
        "timeline_work_busy",
        "timeline_work_stale",
        "account_attention_inflight",
        "no_new_experience",
      ].includes(retryableReason)) {
        return false;
      }
      const coreJourneyCode = `PROACTIVE_${(
        retryableReason || (result?.held_silence ? "HELD_SILENCE" : "NOT_TRIGGERED")
      ).replace(/[^a-z0-9_-]/gi, "_").toUpperCase()}`.slice(0, 160);
      throw Object.assign(new Error("forced proactive contact reached a terminal non-delivery state"), { coreJourneyCode });
    },
    {
      label: "forced proactive contact",
      // 后台世界状态更新可能正在真实模型准入预算内等待，保留忙碌重试边界。
      timeoutMs: 180_000,
      intervalMs: 250,
    },
  );
  assert.equal(proactive?.event?.status, "fired");
  assert.equal(
    Number(proactive?.history_id),
    Number(proactive?.event?.history_id),
    "proactive audit event and delivered history must stay linked",
  );
  return {
    nextDay,
    scheduleVersion,
    eventPlanEventId,
    eventPlanRunId,
    scheduleFingerprint,
    proactiveEventId: positiveInteger(
      proactive?.event?.id,
      "proactive event id",
    ),
  };
}

export async function exerciseRelationshipLifecycle(page, {
  origin,
  roleId,
  roleName,
  mobile,
  journeyName,
}) {
  await page.goto(`${origin}/capabilities/${roleId}?panel=preferences`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "能力", exact: true }).waitFor({
    timeout: 30_000,
  });

  const intimacySwitch = page.getByRole("switch", { name: "是否允许形成亲密关系" });
  await intimacySwitch.waitFor({ state: "visible", timeout: 30_000 });
  await withCoreJourneyCode("RELATIONSHIP_INITIAL_INTIMACY_STATE", async () => {
    assert.equal(await intimacySwitch.isChecked(), false, "new role starts outside intimacy authorization");
  });
  await intimacySwitch.click();
  await page.getByRole("button", { name: "保存相处偏好" }).click();
  const enableDialog = page.getByRole("dialog", { name: "允许形成亲密关系？" });
  await enableDialog.waitFor({ state: "visible" });
  await enableDialog.getByRole("button", { name: "确认并保存" }).click();
  await withCoreJourneyCode("RELATIONSHIP_INTIMACY_ENABLE_TIMEOUT", () => pollUntil(
    () => gameApi(page, `/relationship/policy?role_id=${roleId}`),
    (policy) => policy?.allow_intimate_relationship === true,
    { label: "intimacy authorization enabled", timeoutMs: 20_000, intervalMs: 120 },
  ));

  const policyBeforePause = await gameApi(page, `/relationship/policy?role_id=${roleId}`);
  await page.goto(`${origin}/chat`, { waitUntil: "domcontentloaded" });
  await withCoreJourneyCode("RELATIONSHIP_CHAT_SURFACE", () => (
    waitForChatSurface(page, roleName)
  ));
  await withCoreJourneyCode("RELATIONSHIP_STATUS_TRIGGER", () => (
    page.getByRole("button", { name: "打开关系状态", exact: true }).click()
  ));
  const relationshipSheet = page.locator(".relationship-status-sheet");
  await withCoreJourneyCode("RELATIONSHIP_SHEET_TIMEOUT", () => (
    relationshipSheet.waitFor({ state: "visible", timeout: 20_000 })
  ));
  const pauseButton = relationshipSheet.getByRole("button", { name: "先别主动联系我", exact: true });
  await withCoreJourneyCode("RELATIONSHIP_PAUSE_BUTTON_TIMEOUT", () => (
    pauseButton.waitFor({ state: "visible", timeout: 20_000 })
  ));
  await pauseButton.click();
  const pauseDialog = page.getByRole("dialog", {
    name: `暂停${roleName}的主动联系？`,
  });
  await withCoreJourneyCode("RELATIONSHIP_PAUSE_DIALOG_TIMEOUT", async () => {
    try {
      await pauseDialog.waitFor({ state: "visible", timeout: 20_000 });
    } catch (error) {
      await captureCriticalPage(page, {
        journey: journeyName,
        pageName: "pause-proactive-preview-missing",
        locator: page.locator("body"),
      }).catch(() => {});
      throw error;
    }
  });
  await withCoreJourneyCode("RELATIONSHIP_PAUSE_PREVIEW_COPY", async () => {
    for (const expectedImpact of [
      "保留全部历史",
      "关系保持不变",
      "暂停主动联系",
      "仍可随时聊天",
    ]) {
      assert.equal(
        await pauseDialog.getByText(expectedImpact, { exact: true }).count(),
        1,
        `pause proactive preview must show ${expectedImpact}`,
      );
    }
  });
  await captureCriticalPage(page, {
    journey: journeyName,
    pageName: "pause-proactive-preview",
    locator: pauseDialog,
    maskSensitive: false,
  });
  await assertCoreJourneyAccessibility(page, {
    label: `${journeyName}:pause-proactive-preview`,
  });
  await pauseDialog.getByRole("button", { name: "确认暂停", exact: true }).click();

  await pollUntil(
    () => gameApi(page, `/proactive/preferences?role_id=${roleId}`),
    (preferences) => preferences?.enabled === false,
    { label: "proactive contact paused", timeoutMs: 20_000, intervalMs: 120 },
  );
  const policyAfterPause = await gameApi(page, `/relationship/policy?role_id=${roleId}`);
  assert.deepEqual(
    {
      allowIntimacy: policyAfterPause?.allow_intimate_relationship,
      track: policyAfterPause?.relationship_policy?.relationship_track,
    },
    {
      allowIntimacy: policyBeforePause?.allow_intimate_relationship,
      track: policyBeforePause?.relationship_policy?.relationship_track,
    },
    "pausing proactive contact must not change the relationship policy",
  );
  const pauseTaskReport = await pollUntil(
    () => gameApi(page, "/tasks"),
    (report) => asArray(report?.tasks).some((task) => (
      task.task_type === "relationship"
      && Number(task.role_id) === roleId
      && task.status === "succeeded"
      && task.title === `已暂停${roleName}的主动联系`
    )),
    { label: "pause proactive task center projection", timeoutMs: 20_000, intervalMs: 120 },
  );
  const pauseTask = asArray(pauseTaskReport.tasks).find((item) => (
    item.task_type === "relationship"
    && Number(item.role_id) === roleId
    && item.status === "succeeded"
    && item.title === `已暂停${roleName}的主动联系`
  ));
  const pauseTaskId = positiveInteger(pauseTask?.task_id, "pause proactive task id");

  await page.goto(`${origin}/capabilities/${roleId}?panel=preferences`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "能力", exact: true }).waitFor({ timeout: 30_000 });
  const proactiveSwitch = page.getByRole("switch", { name: "允许主动联系" });
  await proactiveSwitch.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await proactiveSwitch.isChecked(), false);
  await proactiveSwitch.click();
  await page.getByRole("button", { name: "保存相处偏好", exact: true }).click();
  await pollUntil(
    () => gameApi(page, `/proactive/preferences?role_id=${roleId}`),
    (preferences) => preferences?.enabled === true,
    { label: "proactive contact restored", timeoutMs: 20_000, intervalMs: 120 },
  );

  // 亲密关系一经允许不可逆转关闭，UI 不再提供「结束亲密关系」入口且开关保持锁定。
  const lockedIntimacySwitch = page.getByRole("switch", { name: "是否允许形成亲密关系" });
  assert.equal(await lockedIntimacySwitch.isChecked(), true);
  assert.equal(await lockedIntimacySwitch.isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "结束亲密关系" }).count(), 0);
  const finalPolicy = await gameApi(page, `/relationship/policy?role_id=${roleId}`);
  assert.equal(finalPolicy?.allow_intimate_relationship, true);
  return {
    pauseTaskId,
    taskId: pauseTaskId,
  };
}

export { verifyCriticalPages } from "./core-journey-domain-flows.mjs";
