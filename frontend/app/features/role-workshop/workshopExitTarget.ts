import { flattenMenus } from "~/features/access/accessPolicy";
import type { useAccess } from "~/features/access/AccessProvider";

export function findWorkshopCreatedDestination(
  access: ReturnType<typeof useAccess>,
  roleId: number,
): string | undefined {
  return ["/chat", "/roles", `/roles/${roleId}/edit`,
    ...flattenMenus(access.snapshot?.menus ?? []).map(menu => menu.path)]
    .find(path => !path.includes("/:") && path !== "/workshop" && access.canVisit(path));
}

export function resolveWorkshopExitTarget(state: unknown): "/chat" | "/roles" {
  if (state && typeof state === "object") {
    const target = (state as { returnTo?: unknown }).returnTo;
    if (target === "/chat" || target === "/roles") return target;
  }
  return "/roles";
}
