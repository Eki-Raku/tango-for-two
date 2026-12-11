import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const runtimeSource = readFileSync(new URL("../../../app/lib/runtime-config.ts", import.meta.url), "utf8");
const buildScriptUrl = new URL("../../../../app/scripts/build-tauri-frontend.mjs", import.meta.url);
const viteConfigSource = readFileSync(new URL("../../../vite.config.ts", import.meta.url), "utf8");
const buildScriptModule = await import(buildScriptUrl);

function validateInSubprocess(value, options) {
  const expression = [
    `import { validatePackagedBackendUrl } from ${JSON.stringify(buildScriptUrl.href)};`,
    `process.stdout.write(validatePackagedBackendUrl(${JSON.stringify(value)}, ${JSON.stringify(options)}));`,
  ].join("");
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", expression], {
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return result;
}

test("packaged backend validation rejects missing and localhost URLs", () => {
  const missing = validateInSubprocess("");
  const localhost = validateInSubprocess("http://127.0.0.1:9876");

  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /VITE_T2_BACKEND_URL/);
  assert.notEqual(localhost.status, 0);
  assert.match(localhost.stderr, /localhost|loopback/i);
});

test("packaged backend validation accepts an explicit remote URL", () => {
  const result = validateInSubprocess(" https://api.game.example/ ");

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "https://api.game.example");
});

test("packaged backend validation rejects URL userinfo", () => {
  const result = validateInSubprocess("https://user:password@api.game.example/service");

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /userinfo|username|password|credentials/i);
});

test("Tauri release rejects remote HTTP while explicit debug builds may use it", () => {
  const release = validateInSubprocess("http://dev-api.game.example", { buildProfile: "release" });
  const debug = validateInSubprocess("http://dev-api.game.example", { buildProfile: "debug" });

  assert.notEqual(release.status, 0);
  assert.match(release.stderr, /release builds require an HTTPS backend/i);
  assert.equal(debug.status, 0, debug.stderr);
  assert.equal(debug.stdout, "http://dev-api.game.example");
});

test("loopback HTTP is accepted only through the explicit debug test marker", () => {
  const ordinaryDebug = validateInSubprocess("http://127.0.0.1:9876", { buildProfile: "debug" });
  const loopbackTest = validateInSubprocess("http://127.0.0.1:9876", {
    buildProfile: "debug",
    allowLoopbackTest: true,
  });

  assert.notEqual(ordinaryDebug.status, 0);
  assert.equal(loopbackTest.status, 0, loopbackTest.stderr);
  assert.equal(loopbackTest.stdout, "http://127.0.0.1:9876");
});

test("generated runtime config carries an auditable release HTTPS policy marker", () => {
  assert.equal(typeof buildScriptModule.createPackagedRuntimeConfig, "function");
  assert.deepEqual(
    buildScriptModule.createPackagedRuntimeConfig("https://api.game.example", "release"),
    {
      backendPath: "https://api.game.example",
      buildProfile: "release",
      transportPolicy: "release-https-required",
    },
  );
});

test("packaged frontend injects its validated remote backend into the bundle", () => {
  const buildScriptSource = readFileSync(buildScriptUrl, "utf8");

  assert.match(
    buildScriptSource,
    /VITE_T2_BACKEND_URL:\s*backendPath/,
    "the bundled frontend must retain the validated remote backend when its runtime config asset is unavailable",
  );
});

test("source tree leaves runtime config generation to the one resolver", () => {
  assert.equal(existsSync(new URL("../../public/t2-config.json", import.meta.url)), false);
  assert.match(readFileSync(new URL("../../../scripts/frontend-backend-config.mjs", import.meta.url), "utf8"), /FRONTEND_BACKEND_CONFIG_FILE = "\.env\.local"/);
});

test("packaged frontend never accepts or sources the server settings encryption key", () => {
  const buildScriptSource = readFileSync(buildScriptUrl, "utf8");

  assert.doesNotMatch(buildScriptSource, /SETTINGS_AES_KEY|validatePackagedSettingsAesKey/);
  assert.doesNotMatch(viteConfigSource, /SETTINGS_AES_KEY|loadBackendSettingsKey|loadFrontendSettingsKey/);
});

test("frontend runtime source no longer invokes a desktop backend sidecar", () => {
  assert.doesNotMatch(runtimeSource, /desktop_runtime_config/);
  assert.doesNotMatch(runtimeSource, /restartDesktopBackend/);
  assert.doesNotMatch(runtimeSource, /restart_desktop_backend/);
  assert.doesNotMatch(runtimeSource, /sidecar/i);
});
