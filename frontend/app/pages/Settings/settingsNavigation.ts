export type SettingsDestination = { id: string; label: string; group: string; tab: string; panel?: string; allowed: boolean };

type Can = (permission: string) => boolean;

function personal(id: string, label: string, allowed: boolean, panel?: string): SettingsDestination {
  return { id, label, group: "个人设置", tab: panel ? "models" : id, panel, allowed };
}

export function personalSettingsDestinations(can: Can): SettingsDestination[] {
  return [
    personal("appearance", "外观", true),
    personal("usage", "用量与套餐", can("settings.usage.view")),
    personal("personal", "个人模型", can("settings.models.view") && can("models.personal"), "personal"),
    personal("notifications", "联系与通知", can("settings.view")),
    personal("guide", "使用引导", can("settings.guide.view")),
    personal("about", "关于", can("settings.about.view")),
  ];
}

export function resolveSettingsDestination(params: URLSearchParams, destinations: SettingsDestination[]) {
  const requestedTab = params.get("tab");
  const requestedPanel = params.get("panel");
  const destination = destinations.find(item => item.tab === requestedTab) ?? destinations[0];
  const selectedModelPanel = requestedPanel === "connections" || requestedPanel === "search";
  const panel = destination.tab === "models" && selectedModelPanel ? requestedPanel : destination.panel;
  return { destination, restricted: !destination.allowed, tab: destination.tab, panel };
}
