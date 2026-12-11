import { useCallback, useLayoutEffect, useRef } from "react";
import { useAuthStore } from "~/stores/authStore";
import { currentAccountScopeKey, selectCurrentAuthSessionId } from "~/lib/account-scope";

/** A → B → A 也是新请求边界；卸载及会话切换后不再接受旧反馈。 */
export function useUiRequestOwner(roleId: number, backendPath?: string, enabled = true) {
  const account = useAuthStore(state => state.user?.user_id);
  const session = useAuthStore(selectCurrentAuthSessionId);
  const key = JSON.stringify([account, session, backendPath, roleId, enabled]);
  const owner = useRef({ key, live: true });
  if (owner.current.key !== key) owner.current = { key, live: true };
  const generation = owner.current;
  useLayoutEffect(() => {
    generation.live = true;
    return () => { generation.live = false; };
  }, [generation]);
  return useCallback(() => {
    const accountScope = currentAccountScopeKey(backendPath, account);
    return () => generation.live && generation === owner.current &&
      currentAccountScopeKey(backendPath, useAuthStore.getState().user?.user_id) === accountScope;
  }, [account, backendPath, generation]);
}
