import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("双端发布清单包含 Tauri 静态更新所需字段", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "t2-release-manifest-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const origin = "https://github.com/Eki-Raku/tango-for-two/releases/download/v0.1.25";
  const macName = "Tango-for-Two-0.1.25-macOS-arm64.app.tar.gz";
  const apkName = "Tango-for-Two-0.1.25-Android-arm64.apk";
  const nsisName = "Tango-for-Two-0.1.25-Windows-x64-setup.exe";
  const msiName = "Tango-for-Two-0.1.25-Windows-x64.msi";
  const mac = join(directory, "mac");
  const android = join(directory, "android");
  mkdirSync(mac);
  mkdirSync(android);
  const build = {
    identifier: "com.tangofortwo",
    version: "0.1.25",
    commit: "a".repeat(40),
    arch: "arm64",
    backendPath: "https://api.example.com",
    updateRepository: "Eki-Raku/tango-for-two",
  };
  writeFileSync(join(mac, "t2-candidate.json"), JSON.stringify({ ...build, platform: "macos" }));
  writeFileSync(join(android, "t2-candidate.json"), JSON.stringify({ ...build, platform: "android", versionCode: 1025 }));
  writeFileSync(join(mac, macName), "归档测试数据");
  writeFileSync(join(mac, macName + ".sig"), "Mac 更新签名测试数据");
  writeFileSync(join(android, apkName), "APK 测试数据");
  const notes = join(directory, "notes.md");
  const output = join(directory, "stable.json");
  writeFileSync(notes, "发布说明");
  const script = fileURLToPath(new URL("../scripts/create-release-manifest.mjs", import.meta.url));
  execFileSync(process.execPath, [script, mac, android, notes, output]);
  const { platforms } = JSON.parse(readFileSync(output, "utf8"));
  for (const platform of Object.values(platforms)) {
    assert.equal(typeof platform.url, "string");
    assert.equal(typeof platform.signature, "string");
  }
  assert.equal(platforms["darwin-aarch64"].url, origin + "/" + macName);
  assert.equal(platforms["android-aarch64"].url, origin + "/" + apkName);
  assert.equal(platforms["darwin-aarch64"].signature, "Mac 更新签名测试数据");
  assert.equal(platforms["android-aarch64"].signature, "");
  assert.equal(platforms["android-aarch64"].version_code, 1025);

  const windows = join(directory, "windows");
  mkdirSync(windows);
  const candidate = { ...build, platform: "windows", arch: "x86_64" };
  writeFileSync(join(windows, "t2-candidate.json"), JSON.stringify(candidate));
  writeFileSync(join(windows, nsisName), "synthetic installer");
  writeFileSync(join(windows, nsisName + ".sig"), "test-only-signature");
  writeFileSync(join(windows, msiName), "synthetic MSI");
  writeFileSync(join(windows, msiName + ".sig"), "msi-only-signature");
  const winOutput = join(windows, "stable.json");
  const args = [script, mac, android, notes, winOutput, windows];
  execFileSync(process.execPath, args);
  const combined = JSON.parse(readFileSync(winOutput, "utf8")).platforms;
  assert.deepEqual(combined["darwin-aarch64"], platforms["darwin-aarch64"]);
  assert.deepEqual(combined["android-aarch64"], platforms["android-aarch64"]);
  assert.equal(combined["windows-x86_64-nsis"].signature, "test-only-signature");
  assert.equal(combined["windows-x86_64-nsis"].size, Buffer.byteLength("synthetic installer"));
  assert.equal(combined["windows-x86_64-msi"].signature, "msi-only-signature");
  assert.equal(combined["windows-x86_64-msi"].url, origin + "/" + msiName);
  assert.equal(combined["windows-x86_64-nsis"].url, origin + "/" + nsisName);
  rmSync(winOutput);
  writeFileSync(join(windows, "t2-candidate.json"), JSON.stringify({ ...candidate, updateRepository: "other/tango-for-two" }));
  assert.throws(() => execFileSync(process.execPath, args, { stdio: "pipe" }));
  writeFileSync(join(windows, "t2-candidate.json"), JSON.stringify({ ...candidate, commit: "b".repeat(40) }));
  assert.throws(() => execFileSync(process.execPath, args, { stdio: "pipe" }));
  writeFileSync(join(windows, "t2-candidate.json"), JSON.stringify(candidate));
  rmSync(join(windows, msiName + ".sig"));
  assert.throws(() => execFileSync(process.execPath, args, { stdio: "pipe" }));
});
