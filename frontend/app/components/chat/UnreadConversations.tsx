import { useEffect, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { selectRoles, useChatStore, useRoleStore } from "~/stores";
import { errorUserMessage } from "~/lib/api-error";

/** 所有主题共用未读会话入口；只有实际打开并读到消息后才推进已读。 */
export function UnreadConversations({ roleId, backendPath }: {
  roleId: number; backendPath: string;
}) {
  const roles = useRoleStore(selectRoles);
  const loadRoles = useRoleStore(state => state.loadRoles);
  const activateRole = useRoleStore(state => state.activateRole);
  const unread = useChatStore(state => state.unreadByRoleId);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const hasUnread = Object.entries(unread).some(([id, count]) => Number(id) !== roleId && count > 0);
  useEffect(() => {
    if (hasUnread) void loadRoles(roleId || undefined);
  }, [hasUnread, loadRoles, roleId]);
  const unreadRoles = roles.filter(role => role.role_id !== roleId && !role.archived_at && unread[role.role_id] > 0);
  if (!unreadRoles.length && !error) return null;
  return <nav aria-label="未读会话" className="relative z-10 flex shrink-0 flex-wrap items-center gap-2 border-b border-border/40 bg-background/80 px-4 py-2">
    {unreadRoles.map(role => <T2Button
      key={role.role_id} size="sm" variant="outline" disabled={switching}
      onClick={() => {
        setError("");
        setSwitching(true);
        void activateRole(role.role_id, backendPath)
          .catch(reason => setError(errorUserMessage(reason, "切换对话失败，请重试。")))
          .finally(() => setSwitching(false));
      }}
    >{role.role_name} · {unread[role.role_id]} 条未读</T2Button>)}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </nav>;
}
