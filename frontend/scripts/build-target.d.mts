export type FrontendBuildTarget = "game-app";
export function frontendBuildTarget(value?: string): FrontendBuildTarget;
export function frontendBuildDirectory(target?: FrontendBuildTarget): string;
