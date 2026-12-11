import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { configureWindowsUpdater, createBrandedTauriConfig } from "../scripts/prepare-public-brand.mjs";

const tauriConfig = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const desktopCapability = JSON.parse(readFileSync(new URL("../src-tauri/capabilities/default.json", import.meta.url), "utf8"));
const mobileCapability = JSON.parse(readFileSync(new URL("../src-tauri/capabilities/mobile.json", import.meta.url), "utf8"));
const rustSource = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
const permissionSource = readFileSync(new URL("../src-tauri/permissions/notifications.toml", import.meta.url), "utf8");
const downloadPermission = readFileSync(new URL("../src-tauri/permissions/save-download.toml", import.meta.url), "utf8");
const appRootSource = readFileSync(new URL("../../frontend/app/root.tsx", import.meta.url), "utf8");

test("Windows packaging uses the public key without an external manifest address", () => {
  const config = structuredClone(tauriConfig);
  configureWindowsUpdater(config, {});
  assert.deepEqual(config, tauriConfig);
  assert.throws(() => configureWindowsUpdater(config, { T2_UPDATE_PUBLIC_KEY: " " }));
  assert.throws(() => configureWindowsUpdater(config, { T2_UPDATE_PUBLIC_KEY: "bad\nkey" }));
  configureWindowsUpdater(config, { T2_UPDATE_PUBLIC_KEY: " public-key " });
  assert.equal(config.bundle.createUpdaterArtifacts, true);
  assert.equal(config.plugins.updater.pubkey, "public-key");
});

test("Tauri production shell uses a CSP and no global API object", () => {
  assert.equal(tauriConfig.app.withGlobalTauri, false);
  assert.equal(typeof tauriConfig.app.security.csp, "string");
  assert.ok(tauriConfig.app.security.csp.length > 20);
  assert.match(tauriConfig.app.security.csp, /default-src 'self'/);
  assert.match(tauriConfig.app.security.csp, /connect-src/);
  assert.doesNotMatch(tauriConfig.app.security.csp, /(?:^|\s)(?:https?|wss?):(?:\s|;|$)/);
  assert.equal(tauriConfig.version, undefined);
  assert.equal(desktopCapability.permissions.includes("core:default"), false);
});

test("release CSP permits only the official root and dedicated service namespace", () => {
  const origin = "https://game.example";
  const config = createBrandedTauriConfig(tauriConfig, {
    desktop_product_name: "Tango for Two",
    desktop_identifier: "com.tangofortwo",
    public_name: "Tango for Two",
  }, origin);
  const directives = Object.fromEntries(config.app.security.csp.split("; ").map((line) => {
    const [name, ...sources] = line.split(" ");
    return [name, sources];
  }));
  for (const directive of ["connect-src", "img-src", "media-src"]) {
    assert.deepEqual(directives[directive].slice(-3), [origin, "https://www.game.example", "https://*.svc.game.example"]);
    assert.ok(!directives[directive].includes("https://*.game.example"));
    assert.ok(directives[directive].every((source) => !/^(https?|wss?):$/.test(source)));
  }
  assert.equal(directives["script-src"].includes(origin), false);
  assert.equal(config.app.security.devCsp, tauriConfig.app.security.devCsp);
});

test("desktop and mobile capabilities are platform-scoped", () => {
  assert.deepEqual(desktopCapability.platforms, ["macOS", "windows", "linux"]);
  assert.deepEqual(mobileCapability.platforms, ["android", "iOS"]);
  assert.equal(mobileCapability.permissions.includes("core:default"), false);
  assert.deepEqual(mobileCapability.windows, ["main"]);
  assert.deepEqual(desktopCapability.windows, ["main"]);
  assert.deepEqual(mobileCapability.permissions, [
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    // The plugin's injected startup script reads permission even when the
    // product uses its own account-scoped notification commands.
    "notification:allow-is-permission-granted",
    "allow-notification-permission-state",
    "allow-request-notification-permission",
    "allow-notify-humanized-reply",
    "allow-notification-routing",
    "allow-save-download",
  ]);
  for (const permission of mobileCapability.permissions) {
    assert.equal(desktopCapability.permissions.includes(permission), true);
  }
  assert.match(permissionSource, /commands\.allow = \["notification_permission_state"\]/);
  assert.match(permissionSource, /commands\.allow = \["request_notification_permission"\]/);
  assert.match(permissionSource, /commands\.allow = \["notify_humanized_reply"\]/);
  assert.match(downloadPermission, /commands\.allow = \["save_download"\]/);
  assert.ok(desktopCapability.permissions.every(permission => !/^(dialog|fs):/.test(permission)));
});

test("native bridge exposes explicit notification permission and deep-link contracts", () => {
  assert.match(rustSource, /notification_permission_state/);
  assert.match(rustSource, /request_notification_permission/);
  assert.match(rustSource, /permission_required/);
  assert.match(appRootSource, /useNativeEntryNavigation\(\)/);
});

test("release packaging scripts verify game-app isolation and signed Android release APKs", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const candidateScript = readFileSync(new URL("../scripts/build-native-candidate.sh", import.meta.url), "utf8");
  assert.match(pkg.scripts["build:android"], /tauri android build --apk --target aarch64 --config src-tauri\/tauri\.brand\.conf\.json/);
  assert.match(candidateScript, /audit-build-target\.mjs game-app/);
  assert.match(candidateScript, /\*-unsigned\.apk/);
  assert.match(candidateScript, /apksigner_bin.*verify --print-certs/);
});
