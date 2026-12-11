import { useEffect, useRef } from "react";
import { useRoleStore } from "~/stores";
import { useAvatarGenerationTasks } from "./useAvatarGenerationTasks";
import { useUiRequestOwner } from "./useUiRequestOwner";

/** 跨路由只监听持久任务；离开编辑进入聊天后也刷新现用双图，不取消后台任务。 */
export function useAppliedRoleMedia(backendPath: string, enabled: boolean) {
  const roleId = useRoleStore(state => state.currentRole?.role_id ?? 0);
  const refreshRoleMedia = useRoleStore(state => state.refreshRoleMedia);
  const captureOwner = useUiRequestOwner(roleId, backendPath, enabled);
  const { taskByRole } = useAvatarGenerationTasks({ enabled: enabled && roleId > 0, roleId, backendPath });
  const task = taskByRole.get(roleId);
  const handled = useRef(new Set<string>());
  useEffect(() => { handled.current = new Set(); }, [captureOwner]);
  useEffect(() => {
    if (task?.application_status !== "applied" || handled.current.has(task.task_id)) return;
    const isCurrent = captureOwner();
    handled.current.add(task.task_id);
    void refreshRoleMedia(roleId).catch(() => { if (isCurrent()) handled.current.delete(task.task_id); });
  }, [captureOwner, refreshRoleMedia, roleId, task]);
}
