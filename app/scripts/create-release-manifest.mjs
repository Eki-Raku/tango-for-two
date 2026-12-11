import { applicationIdentifier } from "./application-identity.mjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { githubRepository, manifestName, releaseAssetName, releaseAssetUrl } from "./github-release.mjs";

const [, , macDirectory, androidDirectory, notesPath, output, windowsDirectory, ...extra] = process.argv;
if (!output || basename(output) !== manifestName || extra.length) {
  throw new Error("用法：npm --prefix app run release:manifest -- <Mac产物目录> <Android产物目录> <说明.md> <输出目录/stable.json> [<Windows产物目录>]");
}

async function candidate(directory) {
  return JSON.parse(await readFile(join(directory, "t2-candidate.json"), "utf8"));
}

async function record(directory, version, platform, signed) {
  const name = releaseAssetName(version, platform);
  const path = join(directory, name);
  const size = (await stat(path)).size;
  if (!size || size > 256 * 1024 * 1024) throw new Error("发布产物大小无效");
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  const signature = signed ? (await readFile(`${path}.sig`, "utf8")).trim() : "";
  if (signed && (!signature || signature.length > 8192)) throw new Error("桌面更新签名缺失或无效");
  return { url: releaseAssetUrl(version, name), size, sha256: digest.digest("hex"), signature };
}

const [mac, android, notes] = await Promise.all([
  candidate(macDirectory), candidate(androidDirectory), readFile(notesPath, "utf8"),
]);
if (mac.platform !== "macos" || android.platform !== "android"
  || mac.updateRepository !== githubRepository || android.updateRepository !== githubRepository
  || !/^[a-f0-9]{40}$/.test(mac.commit) || mac.commit !== android.commit || mac.backendPath !== android.backendPath
  || mac.version !== android.version || mac.identifier !== applicationIdentifier || android.identifier !== mac.identifier
  || !["arm64", "x86_64"].includes(mac.arch) || android.arch !== "arm64"
  || !Number.isSafeInteger(android.versionCode) || android.versionCode <= 0 || android.versionCode > 2_147_483_647
  || [...notes.trim()].length > 12_000) {
  throw new Error("两端须为同一冻结提交、版本、后端、应用标识和 GitHub 更新仓库的候选");
}

const macTarget = mac.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64";
const androidTarget = "android-aarch64";
const [macRecord, androidRecord] = await Promise.all([
  record(macDirectory, mac.version, macTarget, true),
  record(androidDirectory, mac.version, androidTarget, false),
]);
const manifest = {
  schema: 1, bundle_id: mac.identifier, version: mac.version, commit: mac.commit, notes: notes.trim(),
  platforms: {
    [macTarget]: macRecord,
    // Tauri 静态清单要求签名字段。Android 的签名由系统验证。
    [androidTarget]: { ...androidRecord, version_code: android.versionCode },
  },
};
if (windowsDirectory) {
  const windows = await candidate(windowsDirectory);
  if (windows.platform !== "windows" || windows.updateRepository !== githubRepository
    || windows.arch !== "x86_64" || windows.version !== mac.version || windows.commit !== mac.commit
    || windows.backendPath !== mac.backendPath || windows.identifier !== mac.identifier) {
    throw new Error("Windows 候选与冻结版本、服务地址或 GitHub 更新仓库不一致");
  }
  for (const format of ["nsis", "msi"]) {
    const target = `windows-${windows.arch}-${format}`;
    manifest.platforms[target] = await record(windowsDirectory, mac.version, target, true);
  }
}
const encoded = `${JSON.stringify(manifest, null, 2)}\n`;
if (Buffer.byteLength(encoded) > 64 * 1024) throw new Error("发布清单超出客户端限制");
await writeFile(output, encoded, { flag: "wx", mode: 0o600 });
