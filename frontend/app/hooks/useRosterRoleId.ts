import { useEffect } from "react";
import { currentAccountScopeKey } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { useRoleStore } from "~/stores/roleStore";
import { useAppConfig } from "./useAppConfig";

/** Links to deleted roles stay empty instead of displaying another role's data. */
export function useRosterRoleId(requestedId: number): number {
  const runtime = useAppConfig();
  const account = useAuthStore(state => state.user?.user_id);
  const scope = currentAccountScopeKey(runtime.backendPath, account);
  const verified = useRoleStore(state => Boolean(scope && state.verifiedRosterScope === scope));
  const present = useRoleStore(state => state.roles.some(role => role.role_id === requestedId));
  const loadRoles = useRoleStore(state => state.loadRoles);
  const explicit = Number.isSafeInteger(requestedId) && requestedId > 0;

  useEffect(() => {
    if (explicit && runtime.remoteReady && !verified) void loadRoles(requestedId);
  }, [explicit, loadRoles, requestedId, runtime.remoteReady, verified]);

  if (!explicit) return runtime.roleId;
  return (verified ? present : requestedId === runtime.roleId) ? requestedId : 0;
}
