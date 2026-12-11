// 在隔离账号的正常角色页翻卡并切换系统配色，采集开始截取画面时两面的真实样式。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { pickOpenPort, startPreview, stopVite, waitForPreviewBuild } from "./runtime-behavior-harness.mjs";
import { startSQLiteHost } from "./sqlite-test-host.mjs";
const port = await pickOpenPort();
const origin = "http://127.0.0.1:" + port;
const preview = startPreview(port, "build-game-app/client");
const directory = await mkdtemp(join(tmpdir(), "t2-role-theme-"));
let browser, host;
try {
  await waitForPreviewBuild(origin, preview);
  host = await startSQLiteHost(origin, {
    dataDirectory: directory
  });
  const saved = await fetch(host.backend + "/api/role/save", {
    method: "POST",
    headers: {
      Origin: origin,
      Authorization: "Bearer " + host.token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      role_name: "翻面验收",
      source_work: "本机样本",
      interaction_mode: "remote"
    })
  });
  assert.equal((await saved.json()).code, 200);
  browser = await chromium.launch();
  const observations = [];
  for (const width of [390, 1180]) {
    const context = await browser.newContext({
      viewport: {
        width,
        height: 844
      },
      colorScheme: "light",
      reducedMotion: "no-preference"
    });
    await context.addInitScript(({
      backend,
      token
    }) => {
      localStorage.setItem("theme", "system");
      localStorage.setItem("t2_auth_session_v2", JSON.stringify({
        version: 2,
        backendScope: backend,
        tokenVersion: 1,
        accessToken: token,
        sessionId: "sqlite-fixture-session"
      }));
    }, {
      backend: host.backend,
      token: host.token
    });
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === "/t2-config.json") return route.fulfill({
        json: {
          backendPath: host.backend
        }
      });
      if (url.origin === origin || ["data:", "blob:"].includes(url.protocol)) return route.continue();
      if (url.origin !== host.backend) return route.abort();
      if (url.pathname === "/api/system/config") {
        const response = await route.fetch();
        const envelope = await response.json();
        envelope.data.theme = "system";
        return route.fulfill({
          response,
          json: envelope
        });
      }
      if (["/api/role/list", "/api/role/detail", "/api/chat/unread-summary"].includes(url.pathname)) return route.continue();
      const data = {
        "/api/access/me": {
          permissions: ["roles.view", "roles.manage", "roles.edit.view", "settings.view"],
          menus: []
        },
        "/api/auth/profile": {
          user_id: "isolated-e2e-player",
          user_name: "隔离账号",
          account_status: "active",
          role: "user",
          is_active: true
        },
        "/api/features/availability": {
          schema_version: 1,
          features: {}
        }
      }[url.pathname] ?? {};
      return route.fulfill({
        json: {
          code: 200,
          msg: "隔离资料",
          data
        }
      });
    });
    const page = await context.newPage();
    await page.goto(origin + "/roles");
    const flip = page.getByRole("button", {
      name: /^查看翻面验收的角色操作/
    });
    await flip.waitFor();
    for (const flipped of [false, true]) {
      if (flipped) {
        await flip.click();
        // 翻转自身的弹簧先结束。这里只检测主题切换时静止的正面与背面。
        await page.waitForFunction(() => {
          const m = getComputedStyle(document.querySelector(".role-gallery-card-body")).transform;
          return m !== "none" && new DOMMatrix(m).m11 < -0.999;
        });
      }
      const themes = /** @type {const} */ (["dark", "light"]);
      for (const theme of themes) {
        await page.evaluate(() => {
          window.roleThemeObservation = null;
          const observer = new MutationObserver(() => {
            if (document.documentElement.dataset.themeInk !== "running") return;
            const style = selector => getComputedStyle(document.querySelector(selector));
            const body = style(".role-gallery-card-body");
            window.roleThemeObservation = {
              flat: body.transformStyle === "flat" && body.transform === "none",
              front: style(".role-gallery-front").visibility,
              back: style(".role-gallery-back").visibility,
              backTransform: style(".role-gallery-back").transform
            };
            observer.disconnect();
          });
          observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme-ink"]
          });
        });
        await page.emulateMedia({
          colorScheme: theme
        });
        try {
          await page.waitForFunction(() => window.roleThemeObservation, null, {
            timeout: 4000
          });
        } catch (error) {
          const diagnostics = await page.evaluate(() => ({
            dark: matchMedia("(prefers-color-scheme: dark)").matches,
            reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
            stored: localStorage.getItem("theme"),
            document: {
              ...document.documentElement.dataset
            },
            transition: typeof document.startViewTransition
          }));
          throw new Error(JSON.stringify({
            width,
            flipped,
            theme,
            diagnostics
          }), {
            cause: error
          });
        }
        const state = await page.evaluate(() => window.roleThemeObservation);
        const correct = state.flat && (flipped ? state.front === "hidden" && state.back === "visible" && state.backTransform === "none" : state.front === "visible" && state.back === "hidden");
        observations.push({
          width,
          flipped,
          theme,
          correct,
          ...state
        });
        await page.waitForFunction(t => !document.documentElement.dataset.themeInk && document.documentElement.dataset.resolvedTheme === t, theme);
      }
    }
    await context.close();
  }
  const expectOld = process.argv.includes("--expect-old");
  assert.ok(observations.every(row => row.correct === !expectOld), JSON.stringify(observations));
  console.log(JSON.stringify(observations, null, 2));
} finally {
  await browser?.close();
  await host?.stop();
  await stopVite(preview);
  await rm(directory, {
    recursive: true,
    force: true
  });
}
