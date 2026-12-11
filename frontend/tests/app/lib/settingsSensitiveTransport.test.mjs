import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { build, loadEnv } from "vite";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";


const frontendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const settingsPath = resolve(frontendRoot, "app/pages/Settings/Settings.tsx");
const systemApiPath = resolve(frontendRoot, "app/lib/api/system.ts");
const tauriBuildPath = resolve(frontendRoot, "../app/scripts/build-tauri-frontend.mjs");
const viteConfigPath = resolve(frontendRoot, "vite.config.ts");

const read = (path) => readSourceFamily(path, "utf8");


test("production frontend source never reads or validates the server SETTINGS_AES_KEY", () => {
  const productionSources = [
    read(settingsPath),
    read(systemApiPath),
    read(tauriBuildPath),
    read(viteConfigPath),
  ].join("\n");

  assert.doesNotMatch(productionSources, /VITE_SETTINGS_AES_KEY/);
  assert.doesNotMatch(productionSources, /encryptSensitivePayload/);
  assert.doesNotMatch(read(tauriBuildPath), /validatePackagedSettingsAesKey/);
});


test("compiled Settings surfaces cannot embed a supplied server-key marker", async () => {
  const forbiddenMarker = "t2-server-master-key-must-not-ship-7f3e91c2";
  const result = await build({
    root: frontendRoot,
    configFile: false,
    logLevel: "silent",
    resolve: {
      alias: {
        "~": resolve(frontendRoot, "app"),
      },
    },
    define: {
      "import.meta.env.VITE_SETTINGS_AES_KEY": JSON.stringify(forbiddenMarker),
    },
    build: {
      write: false,
      lib: {
        entry: {
          settings: settingsPath,
        },
        formats: ["es"],
      },
    },
  });
  const buildResults = Array.isArray(result) ? result : [result];
  const compiledSource = buildResults
    .flatMap((item) => item.output || [])
    .filter((item) => item.type === "chunk")
    .map((item) => item.code)
    .join("\n");

  assert.ok(compiledSource.length > 0, "the test must inspect real Vite output");
  assert.doesNotMatch(compiledSource, new RegExp(forbiddenMarker));
});


test("configured Vite environment excludes a supplied server key from import.meta.env", async () => {
  const forbiddenMarker = "t2-server-master-key-must-not-ship-vite-env";
  const previousValue = process.env.VITE_SETTINGS_AES_KEY;
  process.env.VITE_SETTINGS_AES_KEY = forbiddenMarker;
  try {
    const { default: viteConfig } = await import(
      new URL("../../../vite.config.ts", import.meta.url)
    );
    const exposedEnv = loadEnv("production", frontendRoot, viteConfig.envPrefix);

    assert.equal(exposedEnv.VITE_SETTINGS_AES_KEY, undefined);
    assert.doesNotMatch(JSON.stringify(exposedEnv), new RegExp(forbiddenMarker));
  } finally {
    if (previousValue === undefined) delete process.env.VITE_SETTINGS_AES_KEY;
    else process.env.VITE_SETTINGS_AES_KEY = previousValue;
  }
});


test("system API keeps deployment credentials outside browser settings transport", () => {
  const apiSource = read(systemApiPath);

  assert.doesNotMatch(apiSource, /sensitive_settings\??\s*:/);
  assert.doesNotMatch(apiSource, /encrypted_sensitive_payload\??\s*:/);
});
