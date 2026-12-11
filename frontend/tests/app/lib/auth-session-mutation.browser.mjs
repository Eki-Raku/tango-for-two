import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright";


const FRONTEND_ROOT = fileURLToPath(new URL("../../..", import.meta.url));


test("real IndexedDB fallback serializes simultaneous session writers across Chromium tabs", async () => {
  const bundle = await build({
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    write: false,
    alias: { "~": `${FRONTEND_ROOT}/app` },
    stdin: {
      resolveDir: FRONTEND_ROOT,
      sourcefile: "auth-session-mutation-browser-entry.ts",
      contents: `
        import { createAuthSessionMutationCoordinator } from "./app/lib/auth-session-mutation.ts";
        const coordinate = createAuthSessionMutationCoordinator({
          webLocks: null,
          indexedDB: window.indexedDB,
          singleContext: false,
        });
        window.runCoordinatedSessionWrite = (backendPath, label, busyWaitMs = 0) => coordinate(
          backendPath,
          () => {
            const observed = localStorage.getItem("auth-session-contender");
            const deadline = performance.now() + busyWaitMs;
            while (performance.now() < deadline) {
              // Keep the first transaction open so the second tab must either
              // queue on the same IDB database or expose the split-lock bug.
            }
            localStorage.setItem("auth-session-contender", label);
            return observed;
          },
        );
      `,
    },
  });
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const context = await browser.newContext();
    await context.route("http://t2-idb.test/**", (route) => route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>IndexedDB auth lock</title>",
    }));
    const firstTab = await context.newPage();
    const secondTab = await context.newPage();
    await Promise.all([
      firstTab.goto("http://t2-idb.test/first"),
      secondTab.goto("http://t2-idb.test/second"),
    ]);
    const moduleSource = bundle.outputFiles[0].text;
    await Promise.all([
      firstTab.addScriptTag({ type: "module", content: moduleSource }),
      secondTab.addScriptTag({ type: "module", content: moduleSource }),
    ]);
    await Promise.all([
      firstTab.waitForFunction(() => typeof window.runCoordinatedSessionWrite === "function"),
      secondTab.waitForFunction(() => typeof window.runCoordinatedSessionWrite === "function"),
    ]);
    await firstTab.evaluate(() => localStorage.setItem("auth-session-contender", "session-old"));

    const observations = await Promise.all([
      firstTab.evaluate(() => window.runCoordinatedSessionWrite(
        "https://api.game.test/tenant-a",
        "session-a",
        150,
      )),
      secondTab.evaluate(() => window.runCoordinatedSessionWrite(
        "https://api.game.test/tenant-b",
        "session-b",
      )),
    ]);
    const finalSession = await firstTab.evaluate(() => localStorage.getItem("auth-session-contender"));

    assert.equal(observations.filter((value) => value === "session-old").length, 1);
    assert.ok(
      observations.includes("session-a") || observations.includes("session-b"),
      "the second transaction must observe the first transaction's committed session",
    );
    assert.ok(finalSession === "session-a" || finalSession === "session-b");
  } finally {
    await browser.close();
  }
});
