import { writeFile } from "node:fs/promises";
import { frontendBuildDirectory, frontendBuildTarget } from "./build-target.mjs";
import { auditFrontendArtifact } from "./audit-build-target.mjs";
import { resolveBuildCommit } from "./build-commit.mjs";

const target = frontendBuildTarget();
const buildDir = `${frontendBuildDirectory(target)}/client`;
await writeFile(`${buildDir}/t2-build-version.json`, `${JSON.stringify({ component: "frontend", commit: resolveBuildCommit(), target })}\n`);
await auditFrontendArtifact(target, buildDir);
