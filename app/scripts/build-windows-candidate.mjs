import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream, mkdirSync, readFileSync, readdirSync, copyFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runNpm } from "../../frontend/scripts/run-npm.mjs";
import { officialRoot } from "./official-root.mjs";
import { releaseRustFlags } from "./release-rustflags.mjs";
import { releaseAssetName } from "./github-release.mjs";

const [ref, destination, backend, signing, ...extra] = process.argv.slice(2);
if (process.platform !== "win32" || process.arch !== "x64" || !ref || !destination || !backend
  || (signing && signing !== "--defer-signing") || extra.length) {
  throw new Error("在 Windows x64 使用 candidate:windows -- <冻结提交> <新目录> <正式 HTTPS 根地址> [--defer-signing]");
}
const deferSigning = signing === "--defer-signing";
if (backend !== officialRoot()) throw new Error("候选后端与正式根地址不一致");
const required = ["T2_UPDATE_PUBLIC_KEY"];
if (!deferSigning) required.push("TAURI_SIGNING_PRIVATE_KEY");
for (const variable of required) {
  if (!process.env[variable]?.trim()) throw new Error(`缺少 ${variable}`);
}
const repo = fileURLToPath(new URL("../../", import.meta.url));
const commit = execFileSync("git", ["-C", repo, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
  { encoding: "utf8" }).trim();
if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("无法确定冻结提交");

const out = resolve(destination);
mkdirSync(out);
const source = join(out, "source");
const artifacts = join(out, "artifacts");
const target = join(out, "target");
mkdirSync(source);
mkdirSync(artifacts);
const archive = join(out, "source.tar");
execFileSync("git", ["-C", repo, "archive", "--format=tar", "-o", archive, commit]);
execFileSync("tar.exe", ["-xf", archive, "-C", source]);

const env = { ...process.env, CARGO_TARGET_DIR: target, T2_BUILD_COMMIT: commit,
  T2_OFFICIAL_ROOT_DOMAIN: new URL(backend).hostname, VITE_T2_BACKEND_URL: backend };
env.CARGO_ENCODED_RUSTFLAGS = releaseRustFlags(source, target, env);
const app = join(source, "app");
const frontend = join(source, "frontend");
const triplet = "x86_64-pc-windows-msvc";
for (const cwd of [frontend, app]) runNpm(["ci", "--include=optional"], { cwd, env, stdio: "inherit" });
const buildArgs = ["run", "build", "--", "--target", triplet, "--bundles", "nsis,msi"];
if (deferSigning) buildArgs.push("--no-sign");
runNpm(buildArgs, { cwd: app, env, stdio: "inherit" });

const bundle = join(target, triplet, "release", "bundle");
const config = JSON.parse(readFileSync(join(app, "src-tauri", "tauri.brand.conf.json"), "utf8"));
const digests = [];
for (const [kind, extension] of [["nsis", ".exe"], ["msi", ".msi"]]) {
  const directory = join(bundle, kind);
  const files = readdirSync(directory).filter(name => name.toLowerCase().endsWith(extension));
  if (files.length !== 1) throw new Error(`未找到唯一的 ${kind} 安装包`);
  const name = releaseAssetName(config.version, `windows-x86_64-${kind}`);
  for (const suffix of deferSigning ? [""] : ["", ".sig"]) {
    const file = join(artifacts, name + suffix);
    copyFileSync(join(directory, files[0] + suffix), file);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    digests.push(`${hash.digest("hex")}  ${basename(file)}`);
  }
}
execFileSync(process.execPath, [join(app, "scripts", "record-native-candidate.mjs"), "windows", commit,
  backend, join(frontend, "build-game-app", "client"), target, artifacts], {
  env: { ...env, T2_CANDIDATE_IDENTIFIER: config.identifier, T2_CANDIDATE_VERSION: config.version,
    T2_CANDIDATE_ARCH: "x86_64" }, stdio: "inherit",
});
writeFileSync(join(artifacts, "SHA256SUMS"), digests.join("\n") + "\n", { flag: "wx" });
console.info(artifacts);
