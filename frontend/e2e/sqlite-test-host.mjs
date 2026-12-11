import assert from "node:assert/strict";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const binary = process.platform === "win32" ? "t2-e2e-host.exe" : "t2-e2e-host";
const targetDirectory = process.env.CARGO_TARGET_DIR || resolve(repo, "target");
const executable = process.env.T2_E2E_HOST || resolve(targetDirectory,
  process.env.CARGO_BUILD_TARGET || "", "debug", binary);

/**
 * @param {string} origin
 * @param {{ replies?: boolean, browserDev?: boolean, dataDirectory?: string }} [options]
 */
export async function startSQLiteHost(origin, { replies = false, browserDev = false, dataDirectory } = {}) {
  const mode = browserDev ? "--browser-dev" : replies ? "--fixture-replies" : null;
  const child = spawn(executable, mode ? [origin, mode] : [origin], {
    env: { ...process.env, T2_E2E_DATA_DIR: dataDirectory || "" }, stdio: [browserDev ? "pipe" : "ignore", "pipe", "inherit"],
  });
  const done = new Promise(resolve => child.once("close", resolve));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (browserDev) child.stdin.end();
      else child.kill("SIGINT");
    }
    return done;
  };
  const lines = createInterface({ input: child.stdout });
  try {
    await once(child, "spawn");
    const [line] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(10_000) }),
      done.then(() => { throw new Error("SQLite host exited before startup"); }),
    ]);
    const { backend, token } = JSON.parse(line);
    assert.equal(new URL(backend).hostname, "127.0.0.1");
    assert.match(token, /^[0-9a-f]{32}$/);
    return { backend, token, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    lines.close();
  }
}
