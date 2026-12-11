export function frontendBuildTarget(value = process.env.T2_FRONTEND_TARGET || "game-app") {
  if (value !== "game-app") throw new Error(`Unsupported T2_FRONTEND_TARGET: ${value}`);
  return value;
}

export function frontendBuildDirectory() {
  return "build-game-app";
}
