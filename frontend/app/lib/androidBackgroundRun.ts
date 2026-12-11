/** Android 原生壳返回的后台运行状态；网页与桌面端没有该桥。 */
export type AndroidBackgroundRunStatus = {
  unrestricted: boolean;
  vendor: "xiaomi" | "android";
};

/** 原生壳从系统设置页返回前台时派发，用于重新读取真实状态。 */
export const NATIVE_RESUME_EVENT = "t2-native-resume";

/** 读取系统是否已豁免省电优化；桥缺失或返回异常时视为不支持。 */
export async function readAndroidBackgroundRunStatus(): Promise<AndroidBackgroundRunStatus | null> {
  const bridge = typeof window === "undefined" ? undefined : window.T2NativeBridge;
  if (!bridge?.getBackgroundRunStatus) return null;
  try {
    const parsed = JSON.parse(await bridge.getBackgroundRunStatus()) as { unrestricted?: unknown; vendor?: unknown };
    if (typeof parsed.unrestricted !== "boolean") return null;
    return { unrestricted: parsed.unrestricted, vendor: parsed.vendor === "xiaomi" ? "xiaomi" : "android" };
  } catch {
    return null;
  }
}

/** 打开系统后台运行设置；返回 false 表示所有系统入口都不可用。 */
export async function openAndroidBackgroundRunSettings(): Promise<boolean> {
  try {
    return await window.T2NativeBridge?.openBackgroundRunSettings?.() === true;
  } catch {
    return false;
  }
}
