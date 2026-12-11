// 仅供隔离 Vite runner 替换配置 Provider；正常登录路由不使用这个模块。
import { useEffect, useState } from "react";

export function useAppConfig() {
  const [roleId, setRoleId] = useState(999);
  useEffect(() => {
    const update = (event: Event) => setRoleId((event as CustomEvent<number>).detail);
    window.addEventListener("schedule-fixture-role", update);
    return () => window.removeEventListener("schedule-fixture-role", update);
  }, []);
  return { roleId, roleName: `合成角色 ${roleId}`, remoteReady: true, backendPath: "http://isolated.invalid" };
}
