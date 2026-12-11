import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { loadPublicBrand, validatePublicBrand } from "../scripts/public-brand.mjs";
import { waitFor } from "./runtime-behavior-harness.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const html = '<!doctype html><meta charset="utf-8"><div id="root"></div><output id="recorded-notifications" hidden></output><script type="module" src="/e2e/runtime-realtime-recovery.fixture.tsx"></script>';
/** @type {[number, number]} */
const initialScope = [101, 11];
const historyRow = (id, chapter, message) => ({ id, chapter_id: chapter, role: "assistant", message, timestamp: Date.now() });
const tailText = (role, chapter) => `历史首屏 ${role}/${chapter}`;

/** @param {import("playwright").Browser} browser */
export async function verifyRealtimeRecovery(browser) {
  /** @type {{ stream?: import("node:http").ServerResponse }} */
  const state = {};
  let history = [];
  let arrivals = [];
  const unexpected = [];
  const server = await createServer({
    root, configFile: false, envDir: false, appType: "custom",
    cacheDir: "output/playwright/.vite/runtime-realtime-recovery",
    resolve: { alias: { "~": `${root}/app` }, dedupe: ["react", "react-dom"] },
    define: { __GAME_PUBLIC_BRAND__: JSON.stringify(validatePublicBrand(loadPublicBrand())) },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [{
      name: "realtime-recovery-fixture",
      configureServer(vite) {
        vite.middlewares.use("/realtime-recovery", (_request, response) => {
          void vite.transformIndexHtml("/realtime-recovery", html).then(source => {
            response.setHeader("Content-Type", "text/html; charset=utf-8");
            response.end(source);
          });
        });
        vite.middlewares.use("/t2-config.json", (request, response) => {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({
            backendPath: `http://${request.headers.host}`, buildProfile: "debug", transportPolicy: "debug-http-explicit",
          }));
        });
        vite.middlewares.use("/api", async (request, response) => {
          const path = request.url?.split("?")[0];
          const reply = (data, status = 200) => {
            response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            response.end(JSON.stringify({ code: status, data }));
          };
          if (request.headers.authorization !== "Bearer recovery-access") return reply(null, 401);
          switch (path) {
            case "/access/me": return reply({ permissions: ["chat.view"], menus: [] });
            case "/system/config": return reply({ role_id: initialScope[0], role_name: "验收角色" });
            case "/notifications/privacy": return reply({ push_preview_level: "generic_message" });
            case "/notifications/presence": return reply(null);
            case "/chat/unread-summary": return reply([]);
            case "/chat/active-reply": return reply({ state: "idle" });
            case "/events/stream":
              state.stream = response;
              return;
            case "/chat/history": {
              const chunks = [];
              for await (const chunk of request) chunks.push(chunk);
              const { role_id: role, chapter_id: chapter, after_id: after } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (after == null) return reply([historyRow(100, chapter, tailText(role, chapter))]);
              const rows = [...history];
              arrivals.push({ role, chapter, after, release: () => {
                if (!response.writableEnded) reply(rows);
              } });
              return;
            }
            default:
              unexpected.push(`${request.method} ${path}`);
              return reply(null, 404);
          }
        });
      },
    }],
  });

  const emit = (stream, id, historyId, content) => {
    const type = "humanized_reply_part";
    const event = {
      schema_version: 2, event_type: type, event_id: id, occurred_at: Date.now(),
      account_id: "recovery-account",
      payload: { role_id: 303, chapter_id: 33, lineage_id: "world-33", job_id: historyId,
        history_id: historyId, part_index: 0, part_count: 1, content },
    };
    stream.write(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const submissions = page => page.evaluate(() => {
    window.dispatchEvent(new Event("recovery:read-notifications"));
    return JSON.parse(document.querySelector("#recorded-notifications")?.textContent || "[]");
  });
  try {
    await server.listen();
    const origin = server.resolvedUrls?.local[0];
    assert.ok(origin);
    for (const scenario of [
      { beforeOpen: null, scope: initialScope },
      { beforeOpen: "切换角色", scope: [202, 22] },
      { beforeOpen: "切换世界线", scope: [101, 12] },
    ]) {
      state.stream = undefined;
      history = [];
      arrivals = [];
      const context = await browser.newContext({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0" });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "platform", { value: "Linux x86_64" });
          Object.defineProperty(document, "hasFocus", { value: () => false });
        });
        await page.goto(`${origin}realtime-recovery`, { waitUntil: "domcontentloaded" });
        await page.getByText(tailText(...initialScope), { exact: true }).waitFor();
        await waitFor(() => state.stream, "首个 SSE 请求等待响应头");
        const stream = state.stream;
        assert.ok(stream);

        const [role, chapter] = scenario.scope;
        if (scenario.beforeOpen) {
          await page.getByRole("button", { name: scenario.beforeOpen, exact: true }).click();
          await page.getByText(tailText(role, chapter), { exact: true }).waitFor();
        }
        assert.equal(arrivals.length, 0, "建连前还没有补读");
        const newReply = `建连等待期间入库的消息 ${role}/${chapter}`;
        history = [historyRow(101, chapter, newReply)];
        stream.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        stream.write(": ready\n\n");
        await waitFor(() => arrivals.length > 0, "首次 SSE 打开后增量补读");
        assert.deepEqual(arrivals.map(({ role, chapter, after }) => [role, chapter, after]), [[role, chapter, 99]]);

        if (scenario.beforeOpen) {
          await page.getByRole("button", { name: "切换世界线", exact: true }).click();
          await page.getByText(tailText(role, chapter + 1), { exact: true }).waitFor();
        }
        const fulfilled = page.waitForResponse(response => response.url().endsWith("/api/chat/history"));
        arrivals[0].release();
        assert.equal(await (await fulfilled).finished(), null);
        if (scenario.beforeOpen) {
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await page.getByText(newReply, { exact: true }).count(), 0, "旧会话的补读不能写回");
          assert.equal(await page.getByText(tailText(role, chapter + 1), { exact: true }).count(), 1);
        } else {
          await page.getByText(newReply, { exact: true }).waitFor();
          emit(stream, "notice-original", 501, "一次提醒");
          await waitFor(async () => (await submissions(page)).length === 1, "首次提交设备提醒");
          emit(stream, "notice-replayed", 501, "同一条未读再次投递");
          emit(stream, "notice-next", 502, "下一条独立提醒");
          await waitFor(async () => (await submissions(page)).length >= 2, "下一条提醒已处理");
          const observed = await submissions(page);
          assert.deepEqual(observed.map(item => item.target.roundKey), ["reply:job:501", "reply:job:502"]);
        }
        assert.deepEqual(errors, []);
        console.log(`通过实时补读与通知检查：${scenario.beforeOpen || "首次建连及重复投递"}`);
      } finally {
        state.stream?.end();
        for (const arrival of arrivals) arrival.release();
        await context.close();
      }
    }
    assert.deepEqual(unexpected, []);
  } finally {
    await server.close();
  }
}
