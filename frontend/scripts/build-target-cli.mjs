import { runNpm } from "./run-npm.mjs";
import { frontendBuildTarget } from "./build-target.mjs";

const target = frontendBuildTarget(process.argv[2]);
const action = process.argv[3] ?? "build";
if (action !== "build" && action !== "dev") throw new Error(`Unsupported frontend action: ${action}`);
runNpm([
  "run", action, ...(process.argv.length > 4 ? ["--", ...process.argv.slice(4)] : []),
], { env: { ...process.env, T2_FRONTEND_TARGET: target }, stdio: "inherit" });
