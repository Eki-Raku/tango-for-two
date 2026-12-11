import type { AccessMenu } from "~/lib/api/access";

export function flattenMenus(menus: AccessMenu[]): AccessMenu[] {
  return menus.flatMap(menu => [menu, ...flattenMenus(menu.children ?? [])]);
}

export function accessPathPermission(path: string): string | null {
  const url = new URL(path, "https://app.invalid");
  const root = url.pathname.split("/")[1];
  if (/^\/roles\/[^/]+\/edit\/?$/.test(url.pathname)) return "roles.edit.view";
  if (root === "settings") {
    const tab = url.searchParams.get("tab") || "appearance";
    return tab === "appearance" ? "settings.view" : ["models", "usage", "guide", "about"].includes(tab) ? `settings.${tab}.view` : "settings.view";
  }
  return ({ chat: "chat.view", online: "chat.view", roles: "roles.view", workshop: "workshop.view", memory: "memories.view", diary: "diary.view", schedule: "events.view", capabilities: "capabilities.view", tasks: "tasks.view", profile: "profile.view" } as Record<string, string>)[root] ?? null;
}
