/** 对应 SceneGlyph 中的转场图标。 */
export type SceneGlyphName = "chat" | "memory" | "diary" | "roles" | "capabilities" | "profile" | "settings" | "schedule" | "tasks";

/** 八个功能域；域内页面使用局部过渡。 */
export type SceneEntry = {
  path: string;
  title: string;
  glyph: SceneGlyphName;
  angle?: number;
};

export const SCENES: readonly SceneEntry[] = [
  { path: "/chat", title: "聊天", glyph: "chat", angle: 0 },
  { path: "/memory", title: "记忆与日记", glyph: "memory", angle: 7 },
  { path: "/roles", title: "角色", glyph: "roles" },
  { path: "/capabilities", title: "能力", glyph: "capabilities" },
  { path: "/profile", title: "账号", glyph: "profile" },
  { path: "/settings", title: "设置", glyph: "settings", angle: 90 },
  { path: "/schedule", title: "近况与日程", glyph: "schedule", angle: 7 },
  { path: "/tasks", title: "任务", glyph: "tasks" },
];

/** 没有固定方向的场景从这里随机取合拢角度。 */
export const SHUTTER_ANGLE_POOL = [0, 90, -7, 7, 83, 97] as const;

/** 根据地址找到所属场景；"/" 视为聊天，子路径归到父场景。 */
export function findScene(pathname: string): SceneEntry | undefined {
  const pathnameOnly = pathname.split(/[?#]/)[0];
  const path = pathnameOnly === "/" ? "/chat" : pathnameOnly === "/diary" ? "/memory" : pathnameOnly.startsWith("/workshop") ? "/roles" : pathnameOnly;
  return SCENES.find((scene) => path === scene.path || path.startsWith(`${scene.path}/`));
}

/** 场景本次转场用的角度：有固定值用固定值，否则随机。 */
export function pickShutterAngle(scene: SceneEntry, random = Math.random): number {
  if (scene.angle !== undefined) return scene.angle;
  return SHUTTER_ANGLE_POOL[Math.floor(random() * SHUTTER_ANGLE_POOL.length)];
}

/** 页面信息只跟随接缝"斜出来的那一点"，限制在 ±10° 内，左右合时文字仍然横排。 */
export function cardTilt(angle: number): number {
  const normalized = ((((angle + 45) % 90) + 90) % 90) - 45;
  return Math.max(-10, Math.min(10, normalized));
}
