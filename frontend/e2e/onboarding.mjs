// Actual routes, synthetic HTTP only. No registration messages or model calls.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createFixture, roleId, accountId } from "./memory-provenance.fixture.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.T2_GUIDE_OUTPUT || `${root}/output/playwright/onboarding`;
await mkdir(out, { recursive: true });
const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
const address = probe.address();
assert.ok(address && typeof address !== "string");
const port = address.port; await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`, backend = "https://guide-fixture.invalid";
const frontend = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: root, env: { ...process.env, VITE_T2_BACKEND_URL: backend, VITE_T2_BROWSER_BACKEND_URL: backend }, detached: true, stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", browser;
const captureState = { /** @type {import("playwright").Page | undefined} */ page: undefined };
for (const stream of [frontend.stdout, frontend.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-4000); });
const result = { checks: [], screenshots: [], errors: [], forbidden: [] };
async function until(check, label) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw Error(label);
}
async function capture(name) {
  const { page } = captureState;
  assert.ok(page);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  const tip = page.getByRole("region", { name: "操作引导" });
  if (await tip.count()) {
    const box = await tip.boundingBox(), viewport = page.viewportSize();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1, JSON.stringify(box));
    const targets = await page.evaluate(() => {
      const tip = document.querySelector(".guide-tip").getBoundingClientRect();
      const target = document.querySelector(".guide-outline");
      if (!target) return null;
      const r = target.getBoundingClientRect();
      return { overlap: tip.left < r.right && tip.right > r.left && tip.top < r.bottom && tip.bottom > r.top };
    });
    if (targets) assert.equal(targets.overlap, false, "tip must not cover target");
  }
  const path = `${out}/${name}.png`; await page.screenshot({ path }); result.screenshots.push(path);
}
const fields = ["background", "speech_pattern", "world_setting", "extra_rules"];
const base = { valence: 0, arousal: 0, control: 0, trust: 0, distance: 0, boundary: 0 };
function task(state) {
  return { task_id: "guide-profile", kind: "profile", state: state.taskState, phase: null,
    started_at_ms: Date.now(), finished_at_ms: null, elapsed_ms: 1, shards: fields.map(key => ({ key, state: "succeeded" })),
    progress: { completed: 4, total: 4 }, warnings: [],
    error: state.taskState === "failed" ? { status: "error", error_code: "WS-2003", error_message: "生成失败" } : null,
    result: state.taskState === "succeeded" ? { status: "ok", data: {
      candidates_by_field: Object.fromEntries(fields.map(field => [field, ["合成角色资料，仅供隔离验收。"]])),
      base_values: base, event_deltas: [], role_name_en: "Test",
    } } : null };
}
async function contextFor(status, viewport, theme = "light", motion = false) {
  const context = await browser.newContext({ viewport, reducedMotion: motion ? "no-preference" : "reduce",
    ...(motion ? { recordVideo: { dir: `${out}/video`, size: viewport } } : {}) });
  const fixture = createFixture(); fixture.state.empty = true;
  const state = { guide: { version: 2, status, step: "name" }, role: false, patches: [], writes: [],
    failProfile: false, failSave: false, failActivation: false, taskState: "running", starts: 0 };
  const profile = { user_id: accountId, user_name: "初始称呼", role: "user", permissions: ["app.chat"], is_active: true,
    account_status: "active", user_timezone: "Asia/Singapore", display_timezone: "Asia/Singapore", avatar_url: null };
  await context.addInitScript(({ backend }) => localStorage.setItem("t2_auth_session_v2", JSON.stringify({ version: 2,
    backendScope: backend, tokenVersion: 1, accessToken: "guide-test-only", sessionId: "guide-test-only" })), { backend });
  await context.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin === backend) {
      const json = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ code: status, data }) });
      if (req.method() === "OPTIONS") return json(null);
      if (path === "/api/access/me") return json({ permissions: [
        "settings.view", "settings.guide.view", "profile.view", "profile.manage", "roles.view",
        "roles.manage", "workshop.view", "workshop.generate", "chat.view",
      ], menus: [] });
      if (path === "/api/auth/onboarding") {
        if (req.method() === "PATCH") {
          const patch = req.postDataJSON(); state.patches.push(patch);
          if (state.holdProgress) {
            state.holdProgress = false;
            await new Promise(resolve => { state.releaseProgress = resolve; });
          }
          if (state.failSave) return json(null, 503);
          if (state.guide.status === "active") Object.assign(state.guide, patch);
        }
        return json(state.guide);
      }
      if (path === "/api/auth/profile") {
        if (req.method() === "PATCH") {
          if (state.failProfile) return json(null, 503);
          const body = req.postDataJSON(); state.writes.push({ path, body }); Object.assign(profile, body);
        }
        return json(profile);
      }
      if (path === "/api/auth/context") return json({ user: profile, permissions: ["app.chat"] });
      if (path === "/api/auth/sessions") return json([]);
      if (path === "/api/auth/avatar") { state.writes.push({ path }); return json({ avatar_url: "" }); }
      if (path === "/api/system/config") {
        if (req.method() === "PUT") {
          if (state.failActivation) return json(null, 503);
          state.role = true; state.writes.push({ path });
        }
        return json({ role_id: state.role ? roleId : null, role_name: state.role ? "验收角色" : "", theme, companion_name: "你" });
      }
      if (path === "/api/role/list") return json(state.role ? [{ role_id: roleId, role_name: "验收角色" }] : []);
      if (path === "/api/role/detail") return json({ role_id: roleId, role_name: "验收角色", event_deltas: [], base_point: base });
      if (path === "/api/relationship/policy") return json({ role_id: roleId, relationship_summary: { text: "", source: "stage_fallback", is_fallback: true, warnings: [] }, relationship_cognition: {} });
      if (path === "/api/chat/typing" || path === "/api/chat/read-cursor") return json({ accepted: true });
      if (path === "/api/chat/active-reply") return json({ phase: "idle", job_id: null, role_id: roleId, chapter_id: 1, part_count: 0, published_parts: 0, source_message_ids: [] });
      if (path === "/api/system/onboarding/readiness") return json({ ready: true, core_ready: true, items: [] });
      if (path === "/api/workshop/draft") return json(null);
      if (path === "/api/character/workshop/profile-candidates/start") { state.starts++; return json({ status: "ok", data: task(state) }); }
      if (path === "/api/character/workshop/tasks/guide-profile") return json({ status: "ok", data: task(state) });
      if (path === "/api/character/workshop/create") {
        state.writes.push({ path, body: req.postDataJSON() }); state.role = true;
        return json({ status: "ok", data: { character_id: roleId, name: "验收角色", avatar_task: null } });
      }
      if (req.method() !== "GET" && !["/api/role/detail", "/api/chat/history", "/api/memory/dashboard"].includes(path)) {
        result.forbidden.push(path); return json(null, 400);
      }
      return fixture.handle(route);
    }
    if (url.origin === origin || ["blob:", "data:"].includes(url.protocol)) return route.continue();
    result.forbidden.push(url.origin); return route.abort();
  });
  const page = await context.newPage();
  captureState.page = page;
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => result.errors.push(error.message));
  return { context, state, page };
}
const tip = () => {
  const { page } = captureState;
  assert.ok(page);
  return page.getByRole("region", { name: "操作引导" });
};
const tipText = text => tip().getByText(text, { exact: false }).waitFor();
const skip = () => tip().getByRole("button", { name: "跳过此步", exact: true }).click();
const next = () => tip().getByRole("button", { name: "继续", exact: true }).click();
try {
  await until(async () => { try { return (await fetch(origin)).ok; } catch { return false; } }, `startup: ${logs}`);
  browser = await chromium.launch({ headless: true });
  const fresh = await contextFor("active", { width: 1280, height: 900 });
  let { page } = fresh;
  await page.goto(`${origin}/chat`);
  await page.waitForURL("**/profile"); await tipText("在这里修改称呼");
  await capture("name-desktop");
  await page.getByRole("button", { name: "编辑资料", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await tipText("在这里修改称呼");
  await page.getByRole("button", { name: "编辑资料", exact: true }).click();
  await page.getByRole("textbox", { name: /称呼/ }).fill("新的称呼");
  fresh.state.failProfile = true;
  await page.getByRole("dialog").getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("dialog").getByText("操作失败，请稍后重试", { exact: true }).waitFor();
  assert.equal(fresh.state.guide.step, "name");
  fresh.state.failProfile = false;
  await page.getByRole("dialog").getByRole("button", { name: "保存", exact: true }).click();
  await tipText("上传图片");
  const png = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 256; const ctx = c.getContext("2d"); ctx.fillStyle = "#d9aa7b"; ctx.fillRect(0,0,256,256); return c.toDataURL().split(",")[1]; });
  await page.locator('input[type="file"]').setInputFiles({ name: "guide.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await page.locator(".ReactCrop__crop-selection").waitFor();
  await capture("avatar-desktop");
  await page.getByRole("dialog").getByRole("button", { name: "确认并上传", exact: true }).click();
  await tipText("沿用当前时区");
  await page.locator('[data-guide="profile-timezone"]').click();
  await capture("timezone-desktop");
  await page.getByRole("combobox", { name: /国家/ }).fill("上海");
  await page.getByRole("option", { name: /中国 · 上海/ }).click();
  await tipText("沿用当前时区");
  await page.getByRole("dialog").getByRole("button", { name: "保存", exact: true }).click();
  await tipText("打开角色列表");
  result.checks.push("真实称呼保存失败不推进、成功推进；上传裁剪保存头像；时区保存后推进");

  await page.locator('[data-destination="roles"]').click();
  await page.locator('[data-guide="role-new"]').click();
  await tipText("填写角色名");
  await page.getByRole("textbox", { name: /角色名/ }).fill("验收角色");
  await page.getByRole("textbox", { name: /来自哪部作品/ }).fill("合成作品");
  await next(); await tipText("创建后不可更改");
  await next(); await tipText("点击生成角色设定");
  assert.equal(fresh.state.starts, 0);
  await page.getByRole("button", { name: "生成角色设定", exact: true }).click();
  await until(() => fresh.state.starts === 1, "generation started");
  await until(async () => await tip().count() === 0, "busy hides guide");
  fresh.state.taskState = "failed";
  await tipText("点击生成角色设定");
  assert.equal(fresh.state.guide.step, "role");
  fresh.state.taskState = "succeeded";
  await page.getByRole("button", { name: "生成角色设定", exact: true }).click();
  await tipText("查看设定");
  await next(); await tipText("参考图用于");
  await capture("reference-desktop");
  await next(); await tipText("可添加原作记忆");
  await page.getByRole("button", { name: "不添加初始记忆", exact: true }).click();
  await tipText("点选要保留");
  await next(); await tipText("暂不开启可随时在能力页打开");
  assert.equal(await page.getByRole("radiogroup", { name: "是否允许形成亲密关系" }).getByRole("radio", { name: "暂不开启", exact: true }).isChecked(), true);
  await next(); await tipText("自动生成画像");
  assert.equal(await page.getByRole("radiogroup", { name: "生成角色画像" }).getByRole("radio", { name: "自动生成", exact: true }).isChecked(), true);
  await page.getByRole("radiogroup", { name: "生成角色画像" }).getByText("暂不生成", { exact: true }).click();
  await next(); await tipText("确认后创建");
  await capture("create-desktop");
  fresh.state.failActivation = true;
  await page.locator('[data-guide="role-create"]').click();
  await page.getByText("角色已创建，当前角色切换失败，请重试。").waitFor();
  assert.equal(fresh.state.guide.status, "active");
  fresh.state.failActivation = false;
  await page.locator('[data-guide="role-create"]').click();
  await page.waitForURL("**/chat");
  await until(() => fresh.state.guide.status === "completed", "created completes");
  assert.equal(fresh.state.writes.filter(w => w.path.endsWith("/workshop/create")).length, 1);
  result.checks.push("真实生成按钮、等待让位、失败可重试；参考图/初始记忆/亲密/画像逐项聚焦且不代选；激活失败不结束、不重复创建；进入聊天才完成");
  await fresh.context.close();

  const old = await contextFor("dismissed", { width: 390, height: 844 }, "dark");
  page = old.page;
  await page.goto(`${origin}/settings?tab=guide`);
  await page.getByRole("button", { name: "重新体验", exact: true }).click();
  await page.waitForURL("**/profile"); await tipText("在这里修改称呼");
  await capture("name-mobile-dark");
  await page.getByRole("button", { name: "编辑资料", exact: true }).click();
  await page.getByRole("textbox", { name: /称呼/ }).fill("手机称呼");
  await capture("name-editor-mobile-dark");
  await page.setViewportSize({ width: 390, height: 440 });
  await capture("name-editor-short-viewport");
  await page.setViewportSize({ width: 390, height: 844 });
  await skip();
  assert.equal(await page.getByRole("textbox", { name: /称呼/ }).inputValue(), "手机称呼");
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  await tipText("上传图片");
  await page.locator('input[type="file"]').setInputFiles({ name: "guide.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await page.locator(".ReactCrop__crop-selection").waitFor();
  await capture("avatar-mobile-dark");
  await page.setViewportSize({ width: 844, height: 390 });
  await capture("avatar-landscape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  await tip().getByRole("button", { name: "暂不设置", exact: true }).click();
  await tipText("沿用当前时区");
  await page.locator('[data-guide="profile-timezone"]').click();
  await capture("timezone-mobile-dark");
  await page.getByRole("combobox", { name: /国家/ }).fill("上海");
  await page.getByRole("option", { name: /中国 · 上海/ }).waitFor();
  await until(async () => await tip().count() === 0, "selection list takes priority");
  await capture("timezone-options-mobile");
  await page.getByRole("combobox", { name: /国家/ }).press("Escape");
  await tipText("沿用当前时区");
  await skip();
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  await tipText("打开角色列表");
  await tip().getByRole("button", { name: "结束引导", exact: true }).click();
  assert.equal(old.state.patches.length, 0); assert.equal(old.state.writes.length, 0);
  result.checks.push("设置重放走真实页面；手机暗色弹窗/裁剪、跳过保留编辑草稿；重放不写引导或业务数据");
  await old.context.close();

  const paused = await contextFor("active", { width: 1280, height: 900 });
  page = paused.page;
  await page.goto(`${origin}/chat`); await tipText("在这里修改称呼");
  await tip().getByRole("button", { name: "收起引导" }).click();
  await until(() => paused.state.guide.paused === true, "pause persisted");
  await page.goto(`${origin}/chat`);
  await page.reload();
  await until(() => page.url().endsWith("/chat") && paused.state.guide.paused, "paused reload");
  await page.goto(`${origin}/settings?tab=guide`);
  await page.getByRole("button", { name: "继续引导", exact: true }).click();
  await page.waitForURL("**/profile"); await tipText("在这里修改称呼");
  await until(() => paused.state.guide.paused === false, "resume persisted");
  result.checks.push("收起跨刷新保留，设置中可从原步骤继续");
  await paused.context.close();

  const leave = await contextFor("active", { width: 390, height: 844 });
  page = leave.page;
  await page.goto(`${origin}/chat`); await tipText("在这里修改称呼");
  leave.state.holdProgress = true;
  await skip(); await tipText("上传图片");
  await until(() => Boolean(leave.state.releaseProgress), "progress request held");
  await tip().getByRole("button", { name: "结束引导", exact: true }).click();
  leave.state.releaseProgress();
  await until(() => leave.state.guide.status === "dismissed", "exit persisted");
  await page.reload();
  await page.getByRole("button", { name: "编辑资料", exact: true }).waitFor();
  assert.equal(await tip().count(), 0); assert.equal(leave.state.writes.length, 0);
  result.checks.push("进度请求未返回时也可跳过/结束，终态不丢失，刷新不再自动引导");
  await leave.context.close();
  const recovered = await contextFor("active", { width: 1280, height: 900 });
  page = recovered.page;
  recovered.state.guide.step = "create";
  await page.goto(`${origin}/chat`);
  await tipText("填写角色名");
  assert.equal(recovered.state.starts, 0);
  await tip().getByRole("button", { name: "结束引导", exact: true }).click();
  result.checks.push("工坊草稿不存在时按真实页面重新定位，无空提示、无自动生成");
  await recovered.context.close();

  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const motion = await contextFor("dismissed", viewport, viewport.width < 640 ? "dark" : "light", true);
    page = motion.page;
    await page.goto(`${origin}/settings?tab=guide`);
    await page.evaluate(() => {
      window.guideFrames = [];
      let first = null;
      function sample(time) {
        const hole = document.querySelector(".guide-opening"), edge = document.querySelector(".guide-outline");
        if (hole && edge) {
          first ??= time;
          window.guideFrames.push({ t: time - first, width: Number(hole.getAttribute("width")),
            padding: (Number(edge.getAttribute("width")) - Number(hole.getAttribute("width"))) / 2 });
        }
        if (!first || time - first < 1400) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    await page.getByRole("button", { name: "重新体验", exact: true }).click();
    await tipText("在这里修改称呼");
    await page.waitForFunction(() => window.guideFrames?.at(-1)?.t > 900);
    const frames = await page.evaluate(() => window.guideFrames);
    const finalWidth = frames.at(-1).width;
    assert.ok(frames.some(f => f.width > finalWidth + 20), "opening must visibly converge");
    assert.ok(frames.some(f => f.padding > 1) && frames.some(f => f.padding < -0.05), "outline settles once with a light rebound");
    await capture(`motion-${viewport.width}`);
    // Interrupt a move with the next step; the previous animation must not reappear.
    await page.evaluate(() => {
      window.guideMoveFrames = [];
      const start = performance.now();
      function sample(time) {
        const opening = document.querySelector(".guide-opening");
        if (opening) window.guideMoveFrames.push(["x", "y", "width", "height"].map(k => Math.round(Number(opening.getAttribute(k)))));
        if (time - start < 1000) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    await skip(); await tipText("上传图片");
    await page.waitForTimeout(80); // Interrupt before the 300 ms transition completes.
    await tip().getByRole("button", { name: "暂不设置", exact: true }).evaluate(element => {
      if (!(element instanceof HTMLButtonElement)) throw new Error("找不到跳过上传按钮");
      element.click();
    });
    await tipText("沿用当前时区");
    await page.waitForTimeout(800); // Include complete motion in the acceptance recording.
    const moveFrames = await page.evaluate(() => window.guideMoveFrames);
    assert.ok(new Set(moveFrames.map(f => f.join(","))).size > 4, "step transition must have intermediate positions");
    const aligned = () => page.evaluate(() => {
      const opening = document.querySelector(".guide-opening"), target = document.querySelector('[data-guide="profile-timezone"]');
      const r = target.getBoundingClientRect();
      return Math.abs(Number(opening.getAttribute("x")) - Math.max(6, r.left - 6)) < 1
        && Math.abs(Number(opening.getAttribute("width")) - (Math.min(innerWidth - 6, r.right + 6) - Math.max(6, r.left - 6))) < 1;
    });
    assert.equal(await aligned(), true);
    await page.setViewportSize({ width: viewport.width, height: viewport.height - 80 });
    await until(aligned, "resize tracks current target");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator('[data-guide="profile-timezone"]').click();
    await tipText("沿用当前时区");
    await capture(`motion-reduced-${viewport.width}`);
    await tip().getByRole("button", { name: "结束引导", exact: true }).click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".guide-layer").count(), 0);
    assert.equal(motion.state.writes.length, 0); assert.equal(motion.state.patches.length, 0);
    await writeFile(`${out}/motion-${viewport.width}.json`, JSON.stringify({ entry: frames, move: moveFrames }));
    const video = page.video();
    await motion.context.close();
    await video.saveAs(`${out}/guide-motion-${viewport.width}.webm`);
    result.checks.push(`${viewport.width}px 正常动效：收拢、轮廓回弹、快速切步、缩放跟随、动态减少动效、退出清理；录屏且零业务写入`);
  }
  assert.deepEqual(result.errors, []); assert.deepEqual(result.forbidden, []);
} catch (error) {
  result.failure = error.message;
  const { page } = captureState;
  if (page && !page.isClosed()) await page.screenshot({ path: `${out}/failure.png` });
  throw error;
} finally {
  await browser?.close();
  if (frontend.exitCode === null) { const stopped = once(frontend, "exit"); process.kill(-frontend.pid, "SIGTERM"); await stopped; }
  await writeFile(`${out}/results.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}
