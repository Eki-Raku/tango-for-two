import { cp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { frontendBuildDirectory } from "./build-target.mjs";

const source = resolve(frontendBuildDirectory(), "client");
const destination = process.argv[2];
if (!destination) throw new Error("A Web artifact destination is required");
await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
await writeFile(resolve(destination, "t2-config.json"), JSON.stringify({
  backendPath: process.env.VITE_T2_BACKEND_URL || "",
}));
