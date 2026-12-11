import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { nativeGamePermission } from "../../../../app/features/access/nativeGameAccess.ts";
import {
  formatDecimalMegabytes,
  formatDiagnosticsClipboard,
  formatDownloadProgress,
  formatPlatformLabel,
  runSingleFlightUpdateCheck,
  shortCommit,
} from "../../../../app/features/settings/aboutUpdateUtils.ts";
import { findFunctionSource, parseTypeScriptSource } from "../../../helpers/typescriptSourceContracts.mjs";

const settingsPath = "../../../../app/features/settings/SystemSettingsSections.tsx";
const settingsSource = readFileSync(new URL(settingsPath, import.meta.url), "utf8");
const settingsFile = parseTypeScriptSource(settingsPath, settingsSource);
const aboutSource = findFunctionSource(settingsFile, "AboutSettingsSection");
const frontendCommit = "0123456789abcdef0123456789abcdef01234567";
const backendCommit = "FEDCBA9876543210FEDCBA9876543210FEDCBA98";

test("native sessions without cloud permissions can open About while console permissions stay blocked", () => {
  assert.equal(nativeGamePermission("settings.about.view", undefined, false), true);
  for (const permission of ["settings.users.view", "settings.access.view", "platform.gateway.manage"]) {
    assert.equal(nativeGamePermission(permission, undefined, false), false, permission);
    assert.equal(nativeGamePermission(permission, [permission], true), false, permission);
  }
});

test("platform labels distinguish native architectures and identify the web client", () => {
  assert.equal(formatPlatformLabel("darwin-aarch64"), "macOS · Apple Silicon");
  assert.equal(formatPlatformLabel("darwin-x86_64"), "macOS · Intel");
  assert.equal(formatPlatformLabel("android-aarch64"), "Android · arm64");
  assert.equal(formatPlatformLabel(" linux-riscv64 "), "linux-riscv64");
  assert.equal(formatPlatformLabel(undefined), "桌面 / 移动客户端");
  assert.equal(formatPlatformLabel(undefined, false), "Web 客户端");
});

test("download sizes use decimal megabytes and omit invalid byte counts", () => {
  assert.equal(formatDecimalMegabytes(1_000_000), "1.0 MB");
  assert.equal(formatDecimalMegabytes(12_500_000), "12.5 MB");
  assert.equal(formatDecimalMegabytes(100_000_000), "100 MB");
  for (const bytes of [0, -1, NaN, Infinity]) {
    assert.equal(formatDecimalMegabytes(bytes), "", String(bytes));
  }
});

test("download progress floors the computed percentage and uses the release size as a fallback", () => {
  const progress = { received: 2_000_000, total: 3_000_000 };
  const expected = { determinate: true, percent: 66, verifying: false, detail: "2.0 MB / 3.0 MB · 66%" };
  assert.deepEqual(formatDownloadProgress(progress, 4_000_000), expected);
  assert.deepEqual(formatDownloadProgress({ ...progress, total: 0 }, 3_000_000), expected);
});

test("download progress clamps both ends and enters verification at 100 percent", () => {
  const total = 2_000_000;
  assert.deepEqual(formatDownloadProgress({ received: -1, total }), {
    determinate: true, percent: 0, verifying: false, detail: "0.0 MB / 2.0 MB · 0%",
  });
  for (const received of [total, total + 1_000_000]) {
    assert.deepEqual(formatDownloadProgress({ received, total }), {
      determinate: true, percent: 100, verifying: true, detail: "2.0 MB / 2.0 MB · 100%",
    });
  }
});

test("download progress stays indeterminate without a positive total", () => {
  for (const total of [0, -1, undefined]) {
    assert.deepEqual(formatDownloadProgress({ received: 1_500_000, total }), {
      determinate: false, percent: 0, verifying: false, detail: "已下载 1.5 MB",
    });
  }
  assert.deepEqual(formatDownloadProgress(), {
    determinate: false, percent: 0, verifying: false, detail: "正在准备下载…",
  });
});

test("short commits abbreviate only full hex hashes and preserve diagnostic text", () => {
  assert.equal(shortCommit(frontendCommit), "01234567");
  assert.equal(shortCommit(backendCommit), "FEDCBA98");
  assert.equal(shortCommit("unknown"), "unknown");
  assert.equal(shortCommit("暂时无法读取后端版本。"), "暂时无法读取后端版本。");
});

test("copied diagnostics include the runtime and both full commit hashes", () => {
  const readAt = "2026-11-24T01:23:45.000Z";
  const installed = { version: "1.2.3", configured: true, restart_pending: false, updating: false };
  const clipboard = formatDiagnosticsClipboard({
    native: true, installed, platformLabel: "macOS · Apple Silicon", frontendCommit, backendCommit, readAt,
  });
  assert.deepEqual(clipboard.split("\n"), [
    "运行环境: macOS · Apple Silicon",
    "客户端版本: 1.2.3",
    `前端提交: ${frontendCommit}`,
    `后端提交: ${backendCommit}`,
    `UTC: ${readAt}`,
  ]);
  assert.match(formatDiagnosticsClipboard({ native: false, platformLabel: "Web 客户端" }), /^运行环境: Web 客户端\n客户端版本: Web$/m);
});

test("concurrent update checks share the same pending promise and execute the checker once", async (t) => {
  const release = { version: "1.2.4", notes: "更新说明", bytes: 2_000_000 };
  const { promise, resolve } = Promise.withResolvers();
  const checker = t.mock.fn(() => promise);
  const first = runSingleFlightUpdateCheck(checker);
  const second = runSingleFlightUpdateCheck(checker);

  try {
    assert.equal(first, second);
  } finally {
    resolve(release);
    await Promise.all([first, second]);
  }
  assert.equal(await first, release);
  assert.equal(checker.mock.callCount(), 1);
  const nextCheck = t.mock.fn(async () => null);
  assert.equal(await runSingleFlightUpdateCheck(nextCheck), null);
  assert.equal(nextCheck.mock.callCount(), 1);
});

test("a failed update check releases the lock so a later check can retry", async (t) => {
  const failure = new Error("更新源暂时不可用");
  const failed = runSingleFlightUpdateCheck(() => Promise.reject(failure));
  await assert.rejects(failed, error => error === failure);

  const checker = t.mock.fn(async () => null);
  const retried = runSingleFlightUpdateCheck(checker);
  assert.notEqual(retried, failed);
  assert.equal(await retried, null);
  assert.equal(checker.mock.callCount(), 1);
});

test("About only starts a silent check when its settings section is visible", () => {
  assert.match(aboutSource, /const visible = useSettingsVisible\(\)/);
  const effects = aboutSource.matchAll(/^  useEffect\(\(\) => \{([^]*?)^  \}, \[([^\]]*)\]\);/gm);
  const [, entryEffect, dependencies] = Array.from(effects).find(([, body]) => body.includes('performCheck("silent"')) ?? [];
  assert.ok(entryEffect, "the silent-check effect should depend on settings visibility");
  assert.ok(dependencies.split(/,\s*/).includes("visible"));
  assert.match(entryEffect, /if \(!visible\) \{[^{}]*return;\s*\}/);
  assert.match(entryEffect, /const info = await readInstalled\(\);\s*if \([^\n]*!visibleRef\.current[^\n]*\) return;/);
  assert.match(entryEffect, /performCheck\("silent", gen\)/);
  assert.match(entryEffect, /document\.visibilityState !== "visible"/);
});

test("About invokes installation only from the explicit update button handler", () => {
  const installHandler = findFunctionSource(settingsFile, "update");
  assert.match(installHandler, /invoke<InstallAction>\("update_install",/);
  assert.equal(Array.from(settingsSource.matchAll(/\bupdate_install\b/g)).length, 1);

  const references = [];
  function visit(node) {
    if (ts.isIdentifier(node) && node.text === "update") {
      const parent = node.parent;
      if (ts.isFunctionDeclaration(parent) && parent.name === node) {
        references.push("declaration");
      } else {
        const click = ts.findAncestor(node, ts.isJsxAttribute);
        assert.equal(click?.getText(settingsFile), "onClick={() => void update()}");
        assert.equal(click.parent.parent.tagName.getText(settingsFile), "T2Button");
        references.push("click");
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(settingsFile);
  assert.deepEqual(references, ["declaration", "click"]);
});
