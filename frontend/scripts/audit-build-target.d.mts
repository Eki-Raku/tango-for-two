import type { FrontendBuildTarget } from "./build-target.mjs";
export function auditRenderedModules(target: FrontendBuildTarget, files: string[]): void;
export function auditFrontendArtifact(target: FrontendBuildTarget, output: string): Promise<void>;
