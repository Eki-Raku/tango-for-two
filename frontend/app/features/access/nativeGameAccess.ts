/**
 * Until cloud RBAC arrives, a verified device session can open the game shell
 * and read local sections. Cloud operations still require a current snapshot.
 */
const localViewPermissions = new Set([
  "chat.view", "roles.view", "memories.view", "diary.view", "events.view",
  "settings.view", "settings.guide.view", "settings.models.view", "settings.about.view", "models.personal", "profile.view",
]);

const localChatPermissions = new Set([
  "workshop.view", "workshop.generate",
  "diary.view", "diary.manage", "memories.view", "memories.manage",
  "events.view", "events.manage", "capabilities.view", "capabilities.manage",
  "chat.view", "chat.send", "roles.view", "roles.edit.view", "roles.manage",
  "tasks.view", "tasks.manage", "chat.stickers.view", "chat.stickers.manage", "roles.stickers.view", "roles.stickers.manage",
]);

const consolePermissions = new Set([
  "settings.users.view", "settings.access.view", "settings.storage.view", "settings.development.view",
  "accounts.view", "platform.gateway.manage", "platform.storage.manage", "platform.models.test",
  "model_packages.manage", "packages.manage", "package_codes.manage", "user_groups.manage",
  "development_clock.manage",
]);

export function nativeGamePermission(code: string, cloudPermissions: readonly string[] | undefined, localChat = false): boolean {
  if (consolePermissions.has(code)) return false;
  if (localChat && localChatPermissions.has(code)) return true;
  if (code === "settings.models.view" || code === "models.personal") return true;
  return cloudPermissions ? cloudPermissions.includes(code) : localViewPermissions.has(code);
}
