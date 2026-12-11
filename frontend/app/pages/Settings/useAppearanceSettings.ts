import { useEffect, useState } from "react";

import type { T2NoticeTone } from "~/hooks/useT2Notice";
import { applyTheme, type ThemePreference } from "~/lib/runtime-config";

type AppearanceOptions = {
  runtimeTheme: ThemePreference;
  setNotice: (message: string, tone?: T2NoticeTone) => void;
};

/**
 * 设置页外观状态：只管当前设备的深浅偏好，本地立即生效并持久化，不同步到云端账户。
 */
export function useAppearanceSettings(options: AppearanceOptions) {
  const [theme, setTheme] = useState<ThemePreference>("system");

  useEffect(() => {
    setTheme(options.runtimeTheme);
  }, [options.runtimeTheme]);

  /** 切换当前设备的深浅偏好；浏览器存储不可用时提示，界面仍按新值显示。 */
  function handleThemeChange(value: ThemePreference) {
    setTheme(value);
    if (!applyTheme(value).persisted) {
      options.setNotice("显示模式已切换，但浏览器未能保存；刷新后可能恢复原设置。", "error");
    }
  }

  return { handleThemeChange, theme };
}
