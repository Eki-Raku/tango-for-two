import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { chromium } from "playwright";
import { pickOpenPort } from "./runtime-behavior-harness.mjs";

const backendPath = "https://api.example.test";
const port = await pickOpenPort();
const origin = `http://127.0.0.1:${port}`;
const server = spawn("npm", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  env: { ...process.env, VITE_T2_BACKEND_URL: backendPath },
  detached: process.platform !== "win32",
  stdio: "ignore",
});

async function stopViteServer(server) {
  if (!server.pid || server.exitCode !== null) return;
  const signal = (name) => {
    if (process.platform === "win32") {
      server.kill(name);
    } else {
      process.kill(-server.pid, name);
    }
  };
  try {
    const gracefulExit = once(server, "exit");
    signal("SIGTERM");
    const stopped = await Promise.race([
      gracefulExit.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 5_000)),
    ]);
    if (!stopped && server.exitCode === null) {
      const forcedExit = once(server, "exit");
      signal("SIGKILL");
      await forcedExit;
    }
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

async function waitForRuntimeConfig() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/t2-config.json`);
      if (response.ok) return response.json();
    } catch {
      // Vite is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Vite runtime config did not become available");
}

try {
  const runtimeConfig = await waitForRuntimeConfig();
  assert.equal(runtimeConfig.backendPath, backendPath);

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.route(`${backendPath}/api/**`, (route) => route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ code: 401, message: "anonymous test session", data: null }),
    }));
    await page.goto(`${origin}/login`, { waitUntil: "domcontentloaded" });
    await assert.doesNotReject(() => page.getByRole("button", { name: "发送验证码" }).waitFor());
    assert.equal(await page.getByText("未配置远端服务地址").count(), 0);
  } finally {
    await browser.close();
  }
} finally {
  await stopViteServer(server);
}
