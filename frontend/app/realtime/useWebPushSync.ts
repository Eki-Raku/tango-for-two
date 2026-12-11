import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";

import { parsePushRole, stripPushRole } from "~/lib/webPush";
import { useRoleStore } from "~/stores";

/**
 * 点击网页通知回到应用时切到对应角色。
 */
export function useWebPushSync({ backendPath, ready, currentRoleId }: {
  backendPath: string; ready: boolean; currentRoleId: number;
}) {
  const location = useLocation();
  const navigate = useNavigate();

  const pushRoleId = parsePushRole(location.search);
  useEffect(() => {
    if (!ready || !pushRoleId) return;
    const target = stripPushRole(location.pathname, location.search);
    if (pushRoleId === currentRoleId) {
      navigate(target, { replace: true });
      return;
    }
    void useRoleStore.getState().activateRole(pushRoleId, backendPath)
      .catch(() => undefined)
      .finally(() => navigate(target, { replace: true }));
  }, [backendPath, currentRoleId, location.pathname, location.search, navigate, pushRoleId, ready]);
}
