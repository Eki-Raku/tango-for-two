import { NotificationSettingsSection } from "~/features/settings/NotificationSettingsSection";
import { PersonalUsageSection } from "~/features/settings/PersonalUsageSection";
import { ModelSettingsSection } from "~/features/settings/ModelSettingsSection";
import { AppearanceSettingsSection } from "~/features/settings/AppearanceSettingsSection";
import { AboutSettingsSection } from "~/features/settings/SystemSettingsSections";
import { GuideSettings } from "~/features/onboarding/GuideViews";
import { useAppearanceSettings } from "./useAppearanceSettings";
import { SettingsVisibility, type SettingsNotice } from "~/features/settings/useSettingsApi";
import type { ThemePreference } from "~/lib/runtime-config";

export default function PersonalSettingsPanels({
  backendPath, remoteReady, theme, onNotice, sessionId,
  tab, panel, mounted, personalModelsMounted, personalModelsSelected,
}: {
  backendPath: string;
  remoteReady: boolean;
  theme: ThemePreference;
  onNotice: SettingsNotice;
  sessionId: string;
  tab: string;
  panel: string;
  mounted: (tab: string) => boolean;
  personalModelsMounted: boolean;
  personalModelsSelected: boolean;
}) {
  const appearance = useAppearanceSettings({
    runtimeTheme: theme,
    setNotice: onNotice,
  });
  return <>
      <section id="settings-appearance" hidden={tab !== "appearance"} aria-label="外观"><SettingsVisibility visible={tab === "appearance"}>
        <AppearanceSettingsSection theme={appearance.theme} onThemeChange={appearance.handleThemeChange} />
      </SettingsVisibility></section>
      <section id="settings-notifications" hidden={tab !== "notifications"} aria-label="联系与通知">{mounted("notifications") && <SettingsVisibility visible={tab === "notifications"}><NotificationSettingsSection backendPath={backendPath} enabled={remoteReady} onSaved={() => onNotice("账号联系与通知设置已保存")} /></SettingsVisibility>}</section>
      <section id="settings-usage" hidden={tab !== "usage"} aria-label="用量与套餐"><SettingsVisibility visible={tab === "usage"}>
        {mounted("usage") && remoteReady && <PersonalUsageSection backendPath={backendPath} sessionId={sessionId} onNotice={onNotice} />}
      </SettingsVisibility></section>
      <section id="settings-guide" hidden={tab !== "guide"} aria-label="使用引导"><SettingsVisibility visible={tab === "guide"}>
        {mounted("guide") && <GuideSettings />}
      </SettingsVisibility></section>
      <section id="settings-models" hidden={!personalModelsSelected} aria-label="模型与网关"><SettingsVisibility visible={personalModelsSelected}> {personalModelsMounted && <ModelSettingsSection panel={panel} backendPath={backendPath} onNotice={onNotice} />}</SettingsVisibility></section>
      <section id="settings-about" hidden={tab !== "about"} aria-label="关于"><SettingsVisibility visible={tab === "about"}> {mounted("about") && <AboutSettingsSection backendPath={backendPath} onNotice={onNotice} />}</SettingsVisibility></section>
  </>;
}
