// 正常日程页面读取/取消/边界生命周期的合成回归；不替代登录后的业务验收。
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}/output/playwright/current-day-schedule-dst/mounted`;
await mkdir(output, { recursive: true });
const server = await createServer({
  configFile: false, envDir: false, root, cacheDir: "node_modules/.vite/current-day-schedule-mounted",
  optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "react-router", "zustand", "radix-ui", "lucide-react"] },
  resolve: { dedupe: ["react", "react-dom"], alias: [
    { find: "~/hooks/useAppConfig", replacement: `${root}/e2e/current-day-schedule.mounted-config.ts` },
    { find: "~", replacement: `${root}/app` },
  ] },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [tailwindcss(), { name: "mounted-schedule-fixture", configureServer(vite) {
    vite.middlewares.use("/schedule-mounted", (_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>日程持续挂载 · 合成数据</title><div id="root"></div><script type="module" src="/e2e/current-day-schedule.mounted.fixture.tsx"></script></html>');
    });
  } }],
});
let browser;
const errors = [], blocked = [], checks = [], screenshots = [];
async function run(browser, origin) {
  async function mounted(name = "period") {
    const context = await browser.newContext({ viewport: { width: 1180, height: 757 }, timezoneId: "Europe/London" });
    const page = await context.newPage();
    const time = name === "publication" ? "2026-12-31T16:00:00Z"
      : name === "dst-ended" ? "2026-11-01T05:20:00Z" : name === "dst" ? "2026-11-01T05:40:00Z"
      : name === "midnight" ? "2026-10-10T06:59:00Z" : "2026-10-10T01:59:00Z";
    await page.clock.install({ time: new Date(time) });
    await page.clock.pauseAt(new Date(time));
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(origin).origin || url.pathname.startsWith("/api")) {
        blocked.push(url.href); await route.abort();
      } else await route.continue();
    });
    await page.goto(`${origin}schedule-mounted?case=${name}`);
    await page.getByRole("heading", { name: "今日日程", exact: true }).waitFor();
    await page.getByRole("region", { name: "安排速览" }).waitFor();
    assert.equal(await page.locator("vite-error-overlay").count(), 0);
    assert.equal(await count(page), 1);
    return page;
  }
  const count = page => page.evaluate(() => window.scheduleMounted.reads.length);
  const overview = page => page.getByRole("region", { name: "安排速览" });
  const locate = page => page.getByRole("button", { name: "回到现在", exact: true });
  const resolve = (page, request, index, overrides = {}) => page.evaluate(
    ({ request, index, overrides }) => window.scheduleMounted.resolve(request, index, overrides), { request, index, overrides });
  async function viewState(page) {
    return page.evaluate(() => {
      const scroller = document.querySelector(".schedule-day-column");
      return { scroll: scroller.scrollTop, focused: document.activeElement?.getAttribute("aria-label"),
        anchor: scroller.querySelectorAll(".today-schedule-row")[8].getBoundingClientRect().top };
    });
  }
  async function screenshot(page, name) {
    const path = `${output}/${name}-1180x757-synthetic.png`;
    await page.screenshot({ path }); screenshots.push(path);
  }
  async function awaitPending(page) {
    await page.getByRole("status").filter({ hasText: "正在更新 · 显示上次日程" }).waitFor();
    assert.equal(await locate(page).isDisabled(), true);
    assert.equal(await page.locator('[aria-current="time"]').count(), 0);
  }

  if (process.argv.includes("--months")) {
    // 对照月界两侧的实际瞬间。最后一项双方同月，可发现测试环境本身读错日期。
    const cases = [
      ["2026-12-31T10:30:00Z", "Pacific/Honolulu", "Pacific/Kiritimati", "2027-01-01"],
      ["2026-12-31T10:30:00Z", "Pacific/Kiritimati", "Pacific/Honolulu", "2026-12-31"],
      ["2024-03-01T00:30:00Z", "Europe/London", "America/Los_Angeles", "2024-02-29"],
      ["2024-03-01T00:30:00Z", "America/Los_Angeles", "Europe/London", "2024-03-01"],
      ["2026-04-30T18:20:00Z", "UTC", "Asia/Kathmandu", "2026-05-01"],
      ["2026-04-30T18:20:00Z", "Asia/Kathmandu", "UTC", "2026-04-30"],
      ["2026-10-10T12:00:00Z", "Europe/London", "Asia/Taipei", "2026-10-10"],
    ];
    const results = [];
    for (const [time, deviceZone, roleZone, roleDate] of cases) {
      const context = await browser.newContext({ timezoneId: deviceZone });
      try {
        const page = await context.newPage();
        page.on("pageerror", error => errors.push(error.message));
        await page.clock.setFixedTime(new Date(time));
        await page.route("**/*", async route => {
          const url = new URL(route.request().url());
          if (url.origin === new URL(origin).origin && !url.pathname.startsWith("/api")) {
            await route.continue();
          } else {
            blocked.push(url.href);
            await route.abort();
          }
        });
        const query = new URLSearchParams({ case: "initial-month", roleZone, roleDate });
        await page.goto(`${origin}schedule-mounted?${query}`);
        const wanted = roleDate.slice(0, 7);
        await page.waitForFunction(month => window.scheduleMounted?.monthReads.includes(month), wanted);
        const [year, month] = wanted.split("-").map(Number);
        await page.getByRole("region", { name: `${year}年${month}月安排` }).waitFor();
        const reads = await page.evaluate(() => [...window.scheduleMounted.monthReads]);
        results.push({ time, deviceZone, roleZone, wanted, reads, passed: reads.every(m => m === wanted) });
        assert.equal(await page.evaluate(() => window.scheduleMounted.generationCalls), 0);
      } finally {
        await context.close();
      }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);
    console.log(JSON.stringify({ monthCases: results }));
    assert.ok(results.every(row => row.passed), "首次进入只应读取角色当地月");
    return;
  }

  const publication = await mounted("publication");
  const newMonth = publication.getByRole("region", { name: "2027年1月安排" });
  const appointment = newMonth.getByText("新月预约", { exact: true });
  const firstActivity = overview(publication).getByRole("heading", { name: "元旦晨间安排", exact: true });
  await appointment.waitFor();
  await firstActivity.waitFor();
  await publication.getByRole("button", { name: "上个月" }).click();
  await publication.getByRole("region", { name: "2026年12月安排" }).waitFor();
  await publication.getByRole("button", { name: "下个月" }).click();
  await appointment.waitFor();
  await publication.evaluate(() => window.scheduleMounted.simulate("2026-12-31T15:59:59Z"));
  await appointment.waitFor({ state: "detached" });
  await firstActivity.waitFor({ state: "detached" });
  assert.match(await newMonth.innerText(), /0 项安排/);
  assert.equal(await newMonth.getByRole("button", { name: "规划所选月份" }).count(), 0);
  const monthReadsBeforeMidnight = await publication.evaluate(() => window.scheduleMounted.monthReads.length);
  await publication.clock.runFor(1_000);
  await appointment.waitFor();
  await firstActivity.waitFor();
  assert.ok(await publication.evaluate(() => window.scheduleMounted.monthReads.length) > monthReadsBeforeMidnight,
    "角色午夜重新读取公开月历");
  assert.equal(await publication.evaluate(() => window.scheduleMounted.generationCalls), 0);
  checks.push("角色当地跨月：之前已读取的下月安排与次日日程在 23:59:59 隐藏，00:00 恢复读取和展示，零生成请求");
  console.log(checks.at(-1));

  function assertAnchorAndFocus(actual, expected, description) {
    assert.deepEqual({ anchor: actual.anchor, focused: actual.focused },
      { anchor: expected.anchor, focused: expected.focused }, description);
  }

  const period = await mounted();
  await period.getByRole("button", { name: "验证刷新前的焦点", exact: true }).evaluate(el => el.focus({ preventScroll: true }));
  await period.locator(".schedule-day-column").evaluate(el => { el.scrollTop = 900; });
  const before = await viewState(period);
  assert.equal(before.focused, "验证刷新前的焦点");
  assert.ok(before.scroll > 0, "滚动实际日程列后再验证");
  await period.clock.runFor(59_999);
  assert.equal(await count(period), 1, "边界前不读取");
  await period.clock.runFor(1);
  await awaitPending(period);
  assert.equal(await count(period), 2);
  await locate(period).dispatchEvent("click");
  const pending = await viewState(period);
  assertAnchorAndFocus(pending, before, "待刷新状态不改变滚动锚点或焦点");
  await screenshot(period, "period-pending");
  await period.locator(".schedule-day-column").evaluate(el => { el.scrollTop = 0; });
  await screenshot(period, "period-pending-overview");
  await period.locator(".schedule-day-column").evaluate((el, scroll) => { el.scrollTop = scroll; }, pending.scroll);
  await resolve(period, 1, 4);
  await overview(period).getByRole("heading", { name: "未知", exact: true }).waitFor();
  assert.equal(await locate(period).isEnabled(), true);
  assertAnchorAndFocus(await viewState(period), before, "新时段确认也不抢滚动或焦点");
  await locate(period).click();
  assert.match(await period.locator('[aria-current="time"]').innerText(), /10:00[\s\S]*未知/);
  assert.equal(await period.locator('[aria-current="time"]').evaluate(el => el === document.activeElement), true);
  await period.clock.runFor(60_000);
  assert.equal(await count(period), 2, "时段内不轮询");
  checks.push("同一页面跨时段：边界仅一次 GET；待刷新和确认后滚动/焦点不变；新定位使用新索引");

  await period.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await count(period), 3, "前台恢复事件共用一个在途读取");
  await resolve(period, 2, 4);
  await period.evaluate(() => window.scheduleMounted.simulate("2026-10-10T04:30:00Z"));
  await awaitPending(period);
  assert.equal(await count(period), 4);
  await resolve(period, 3, 6);
  await overview(period).getByRole("heading", { name: "午餐", exact: true }).waitFor();
  await period.evaluate(() => window.scheduleMounted.simulate("2026-10-10T01:30:00Z"));
  await awaitPending(period);
  assert.equal(await count(period), 5);
  await resolve(period, 4, 3);
  await overview(period).getByRole("heading", { name: "上午课程", exact: true }).waitFor();
  assert.equal(await locate(period).isEnabled(), true);
  checks.push("前台恢复合并读取；模拟业务时钟向前/向后跳转均使不再有效的旧目标失效并重新确认");

  const midnight = await mounted("midnight");
  await midnight.clock.runFor(60_000);
  await awaitPending(midnight);
  assert.equal(await count(midnight), 2, "24:00 与午夜同一时刻只读取一次");
  await screenshot(midnight, "role-midnight-pending");
  await resolve(midnight, 1, 0, { schedule_date: "2026-10-10", timezone_name: "America/Los_Angeles" });
  await overview(midnight).getByRole("heading", { name: "休息", exact: true }).waitFor();
  assert.match(await midnight.locator(".role-day-schedule-context").innerText(), /2026年10月10日[\s\S]*America\/Los_Angeles/);
  await locate(midnight).click();
  assert.equal(await midnight.locator(".today-schedule-row").first().getAttribute("aria-current"), "time");
  checks.push("伦敦浏览器中的洛杉矶角色持续跨午夜：日期和第一项由新响应确认，合并午夜/24:00 边界");

  const failure = await mounted();
  await failure.clock.runFor(60_000);
  await awaitPending(failure);
  await failure.evaluate(() => window.scheduleMounted.fail(1));
  await failure.getByRole("status").filter({ hasText: "更新失败 · 显示上次日程" }).waitFor();
  assert.equal(await locate(failure).isDisabled(), true);
  await failure.clock.runFor(600_000);
  assert.equal(await count(failure), 2, "失败后不循环重试过期边界");
  await screenshot(failure, "boundary-failure");
  await failure.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.equal(await count(failure), 3);
  await resolve(failure, 2, 4);
  await overview(failure).getByRole("heading", { name: "未知", exact: true }).waitFor();
  assert.equal(await locate(failure).isEnabled(), true);
  checks.push("边界读取失败保留旧计划且禁用定位；十分钟无重复重试；前台恢复后的新响应恢复定位");

  const unconfirmed = await mounted();
  await unconfirmed.clock.runFor(60_000);
  await awaitPending(unconfirmed);
  await resolve(unconfirmed, 1, 3); // 成功信封中的索引依然属于已结束时段。
  await unconfirmed.getByRole("status").filter({ hasText: "时段已过期 · 待更新" }).waitFor();
  assert.equal(await locate(unconfirmed).isDisabled(), true);
  await unconfirmed.clock.runFor(60_000);
  assert.equal(await count(unconfirmed), 2, "过期成功响应既不能恢复定位，也不能形成重复刷新循环");
  await unconfirmed.evaluate(() => window.dispatchEvent(new Event("focus")));
  await resolve(unconfirmed, 2, 4);
  await overview(unconfirmed).getByRole("heading", { name: "未知", exact: true }).waitFor();
  assert.equal(await locate(unconfirmed).isEnabled(), true);
  checks.push("成功返回的过期索引不等于已确认当前安排：继续禁用，恢复前台取得有效响应后才开放定位");

  const inFlight = await mounted();
  await inFlight.clock.runFor(30_000);
  await inFlight.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.equal(await count(inFlight), 2);
  await inFlight.clock.runFor(30_000);
  await awaitPending(inFlight);
  assert.equal(await count(inFlight), 2, "边界先合并已有读取，不同时驱动两条链");
  await resolve(inFlight, 1, 3);
  await awaitPending(inFlight);
  assert.equal(await count(inFlight), 3, "旧读取未覆盖新边界时补一次只读读取");
  await resolve(inFlight, 2, 4);
  await overview(inFlight).getByRole("heading", { name: "未知", exact: true }).waitFor();
  assert.equal(await locate(inFlight).isEnabled(), true);
  checks.push("读取横跨时段边界：先合并，过期响应后仅补一次必要读取，不形成重复定时驱动");

  const midnightAfterFailure = await mounted();
  await midnightAfterFailure.clock.runFor(60_000);
  await awaitPending(midnightAfterFailure);
  await midnightAfterFailure.evaluate(() => window.scheduleMounted.fail(1));
  await midnightAfterFailure.getByRole("status").filter({ hasText: "更新失败 · 显示上次日程" }).waitFor();
  await midnightAfterFailure.clock.runFor(14 * 60 * 60_000);
  await awaitPending(midnightAfterFailure);
  assert.equal(await count(midnightAfterFailure), 3, "时段读取失败后午夜仍单独触发一次");
  await resolve(midnightAfterFailure, 2, 0, { schedule_date: "2026-10-11" });
  await overview(midnightAfterFailure).getByRole("heading", { name: "休息", exact: true }).waitFor();
  assert.equal(await locate(midnightAfterFailure).isEnabled(), true);
  checks.push("当前时段结束和独立角色午夜各触发一次；小时边界失败不会取消午夜观察");

  const race = await mounted();
  await race.clock.runFor(60_000);
  await awaitPending(race);
  await race.evaluate(() => window.scheduleMounted.role(1000));
  await race.waitForFunction(() => window.scheduleMounted.reads.at(-1)?.roleId === 1000, undefined, { polling: 50 });
  assert.equal(await count(race), 3);
  assert.equal(await race.evaluate(() => window.scheduleMounted.reads[1].aborted), true);
  await resolve(race, 2, 4, { timezone_name: "Asia/Taipei" });
  await overview(race).getByRole("heading", { name: "未知", exact: true }).waitFor();
  await resolve(race, 1, 3, { role_id: 999 });
  assert.match(await race.locator(".role-day-schedule-context").innerText(), /Asia\/Taipei/);
  assert.equal(await overview(race).getByRole("heading", { name: "上午课程", exact: true }).count(), 0);
  assert.equal(await locate(race).isEnabled(), true);
  await locate(race).click();
  assert.match(await race.locator('[aria-current="time"]').innerText(), /10:00[\s\S]*未知/);
  await screenshot(race, "role-race-new-target");
  checks.push("边界读取期间切角色：旧请求取消且迟到响应不能覆盖新角色；定位只指向新 scope 行");

  const rollback = await mounted("dst");
  await overview(rollback).getByRole("heading", { name: "回拨前计划", exact: true }).waitFor();
  await rollback.getByRole("button", { name: "验证刷新前的焦点", exact: true }).evaluate(el => el.focus({ preventScroll: true }));
  await rollback.locator(".schedule-day-column").evaluate(el => { el.scrollTop = 900; });
  const beforeRollback = await viewState(rollback);
  await rollback.clock.runFor(20 * 60_000 - 1);
  assert.equal(await count(rollback), 1, "05:40 UTC 读取后在回拨前不轮询");
  await rollback.clock.runFor(1);
  await awaitPending(rollback);
  assert.equal(await count(rollback), 2, "06:00 UTC 偏移跳变合并进唯一边界定时器");
  await rollback.clock.runFor(10 * 60_000);
  await awaitPending(rollback);
  assert.equal(await count(rollback), 2, "06:10 UTC 本地回到 01:10，旧 01:30–02:00 不得继续有效或重复读取");
  await locate(rollback).dispatchEvent("click");
  const pendingRollback = await viewState(rollback);
  assertAnchorAndFocus(pendingRollback, beforeRollback, "回拨待刷新不得滚动或聚焦旧项");
  await rollback.locator(".schedule-day-column").evaluate(el => { el.scrollTop = 0; });
  await screenshot(rollback, "dst-rollback-pending");
  await rollback.locator(".schedule-day-column").evaluate((el, scroll) => { el.scrollTop = scroll; }, pendingRollback.scroll);
  await rollback.evaluate(() => window.scheduleMounted.fail(1));
  await rollback.getByRole("status").filter({ hasText: "更新失败 · 显示上次日程" }).waitFor();
  assert.equal(await locate(rollback).isDisabled(), true);
  await rollback.clock.runFor(60_000);
  assert.equal(await count(rollback), 2, "回拨刷新失败不循环重试");
  await rollback.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.equal(await count(rollback), 3);
  await rollback.evaluate(() => window.scheduleMounted.rollback(2, 1));
  await overview(rollback).getByRole("heading", { name: "重复小时计划", exact: true }).waitFor();
  assert.equal(await locate(rollback).isEnabled(), true);
  assertAnchorAndFocus(await viewState(rollback), beforeRollback, "回拨恢复后的新响应不抢位置或焦点");
  await locate(rollback).click();
  assert.match(await rollback.locator('[aria-current="time"]').innerText(), /01:00[\s\S]*重复小时计划/);
  assert.equal(await rollback.locator('[aria-current="time"]').evaluate(el => el === document.activeElement), true);
  checks.push("纽约 DST 回拨持续挂载：05:40 读取 01:30–02:00；06:00 一次刷新；06:10 旧目标禁用；失败诚实反馈；前台恢复后只定位新响应");

  await rollback.evaluate(() => window.dispatchEvent(new Event("focus")));
  const newYork = { schedule_date: "2026-11-01", timezone_name: "America/New_York" };
  await resolve(rollback, 3, 0, newYork); // 00:00–07:00 跨偏移变化，UTC 起止仍包住回拨前时刻。
  await overview(rollback).getByRole("heading", { name: "休息", exact: true }).waitFor();
  await rollback.evaluate(() => window.scheduleMounted.simulate("2026-11-01T05:50:00Z"));
  await awaitPending(rollback);
  assert.equal(await count(rollback), 5, "模拟时钟回到不同偏移时，即使仍在 UTC 起止窗口内也只读刷新一次");
  await resolve(rollback, 4, 0, newYork);
  await overview(rollback).getByRole("heading", { name: "休息", exact: true }).waitFor();
  assert.equal(await locate(rollback).isEnabled(), true);
  await rollback.evaluate(() => window.scheduleMounted.simulate("2026-11-01T06:10:00Z"));
  await awaitPending(rollback);
  assert.equal(await count(rollback), 6, "模拟向前跨偏移变化也走同一刷新链");
  await resolve(rollback, 5, 0, newYork);
  await overview(rollback).getByRole("heading", { name: "休息", exact: true }).waitFor();
  assert.equal(await locate(rollback).isEnabled(), true);
  checks.push("持续挂载的模拟时钟往返 DST 偏移：跨偏移的长时段也必须重新确认，不受 UTC 起止仍有效的假象影响");

  const endedBeforeRollback = await mounted("dst-ended");
  await endedBeforeRollback.clock.runFor(10 * 60_000);
  await awaitPending(endedBeforeRollback);
  assert.equal(await count(endedBeforeRollback), 2);
  await endedBeforeRollback.evaluate(() => window.scheduleMounted.fail(1));
  await endedBeforeRollback.getByRole("status").filter({ hasText: "更新失败 · 显示上次日程" }).waitFor();
  await endedBeforeRollback.clock.runFor(30 * 60_000 - 1);
  assert.equal(await count(endedBeforeRollback), 2, "较早时段失败后不轮询");
  await endedBeforeRollback.clock.runFor(1);
  await awaitPending(endedBeforeRollback);
  assert.equal(await count(endedBeforeRollback), 3, "05:30 时段结束读取失败后，06:00 偏移变化仍独立触发一次");
  await endedBeforeRollback.evaluate(() => window.scheduleMounted.rollback(2, 1));
  await overview(endedBeforeRollback).getByRole("heading", { name: "重复小时计划", exact: true }).waitFor();
  assert.equal(await locate(endedBeforeRollback).isEnabled(), true);
  checks.push("较早时段边界失败不吞掉后续 DST 偏移边界：无轮询，回拨时独立刷新一次并确认重复小时当前项");

  for (const page of [period, midnight, failure, unconfirmed, inFlight, midnightAfterFailure, race, rollback, endedBeforeRollback]) {
    assert.equal(await page.evaluate(() => window.scheduleMounted.generationCalls), 0);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(blocked, []);
  const report = { passed: true, data: "synthetic", normalLoginAcceptance: false, checks, screenshots,
    errors, blocked, realBackendRequests: 0, generationRequests: 0 };
  await writeFile(`${output}/mounted-report.json`, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  await run(browser, server.resolvedUrls.local[0]);
} finally {
  await browser?.close();
  await server.close();
}
