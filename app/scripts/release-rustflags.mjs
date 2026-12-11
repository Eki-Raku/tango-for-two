import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const separator = "\x1f";

export function releaseRustFlags(source, target, env = process.env) {
  const home = homedir();
  const sysroot = execFileSync(env.RUSTC || "rustc", ["--print", "sysroot"], {
    cwd: source, env, encoding: "utf8",
  }).trim();
  const prefixes = [
    [home, "/t2-build/home"],
    [env.CARGO_HOME || resolve(home, ".cargo"), "/t2-build/cargo"],
    [env.RUSTUP_HOME || resolve(home, ".rustup"), "/t2-build/rustup"],
    [sysroot, "/t2-build/rust"],
    [source, "/t2-build/source"],
    [target, "/t2-build/target"],
  ];
  // Rust 使用最后一个匹配的映射。先覆盖整个用户目录，再精确区分依赖和工具链。
  const previous = env.CARGO_ENCODED_RUSTFLAGS || (env.RUSTFLAGS || "").trim().split(/\s+/).filter(Boolean).join(separator);
  return [
    previous,
    ...prefixes.map(([from, to]) => `--remap-path-prefix=${resolve(from)}=${to}`),
  ].filter(Boolean).join(separator);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , source, target] = process.argv;
  process.stdout.write(releaseRustFlags(source, target));
}
