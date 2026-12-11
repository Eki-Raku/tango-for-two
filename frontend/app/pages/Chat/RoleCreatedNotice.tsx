import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { T2Toast } from "~/components/ui/t2-toast";

/** 创建后直接聊天时仍交代画像的进度，不让可选画像阻塞对话。 */
export function RoleCreatedNotice() {
  const location = useLocation();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState(false);
  const state = location.state as { justCreatedName?: string; avatarTaskStarted?: boolean; avatarStartUnconfirmed?: boolean } | null;
  if (dismissed || !state?.justCreatedName) return null;
  const message = state.avatarTaskStarted ? "角色已创建，画像正在后台生成，可在任务页查看进度。"
    : state.avatarStartUnconfirmed ? "角色已创建，画像任务正在确认，可在任务页查看。"
      : "角色已创建。";
  return <T2Toast message={message} tone="info" durationMs={8000} onDismiss={() => {
    setDismissed(true);
    navigate(location.pathname + location.search, { replace: true, state: null });
  }} />;
}
