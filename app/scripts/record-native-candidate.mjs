import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { githubRepository } from "./github-release.mjs";

const [, , platform, commit, backendPath, frontend, target, artifacts] = process.argv;
const packaged = JSON.parse(readFileSync(join(frontend, "t2-config.json"), "utf8"));
if (packaged.backendPath !== backendPath || packaged.buildProfile !== "release") {
  throw new Error("前端内嵌后端地址或构建模式与候选参数不一致");
}
const version = JSON.parse(readFileSync(join(frontend, "t2-build-version.json"), "utf8"));
if (version.target !== "game-app" || version.commit !== commit) {
  throw new Error("前端构建版本与冻结提交不一致");
}

const buildRoots = [target, ...readdirSync(target, { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => join(target, entry.name))];
const nativeBuilds = buildRoots.map(root => join(root, "release", "build")).filter(existsSync)
  .flatMap(build => readdirSync(build).filter(name => name.startsWith("t2-desktop-"))
    .map(name => join(build, name, "output")).filter(existsSync));
if (!nativeBuilds.length || nativeBuilds.some(path => {
  const output = readFileSync(path, "utf8").split(/\r?\n/);
  return !output.includes(`cargo:rustc-env=T2_NATIVE_BACKEND=${backendPath}`)
    || !output.includes("cargo:rustc-cfg=t2_github_updates");
})) {
  throw new Error("原生编译的后端地址或 GitHub 更新通道与候选参数不一致");
}

const manifest = {
  platform, commit, backendPath,
  identifier: process.env.T2_CANDIDATE_IDENTIFIER,
  version: process.env.T2_CANDIDATE_VERSION,
  arch: process.env.T2_CANDIDATE_ARCH,
  versionCode: process.env.T2_CANDIDATE_VERSION_CODE ? Number(process.env.T2_CANDIDATE_VERSION_CODE) : undefined,
  updateRepository: githubRepository,
};
writeFileSync(join(artifacts, "t2-candidate.json"), `${JSON.stringify(manifest, null, 2)}\n`);
