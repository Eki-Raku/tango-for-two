import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";

export function runNpm(args, options) {
  // npm sets npm_execpath for lifecycle scripts. Invoking the JS entry point
  // preserves each argument on Windows, including paths containing spaces.
  const cli = process.env.npm_execpath || (process.platform === "win32"
    ? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
    : null);
  return cli
    ? execFileSync(process.execPath, [cli, ...args], options)
    : execFileSync("npm", args, options);
}
