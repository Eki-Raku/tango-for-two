import { mockIPC } from "@tauri-apps/api/mocks";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AccessProvider, useAccess } from "~/features/access/AccessProvider";
import { AppConfigProvider, useAppConfig } from "~/hooks/useAppConfig";
import { setStoredAuthTokens } from "~/lib/auth-tokens";
import { persistRuntimeConfig, loadRuntimeConfig } from "~/lib/runtime-config";
import { AccountRealtimeProvider } from "~/realtime/AccountRealtimeProvider";
import { useAuthStore } from "~/stores/authStore";
import { useChatStore } from "~/stores/chatStore";

const submissions: unknown[] = [];
Object.assign(window, { isTauri: true });
mockIPC((command, args) => {
  switch (command) {
    case "native_notification_platform": return "macos";
    case "set_notification_scope":
    case "take_notification_target": return null;
    case "notify_humanized_reply":
      submissions.push(args);
      // A declined submission must not be repeated on delivery of the same unread fact.
      return "denied";
    default: throw new Error(`Unexpected bridge request ${command}`);
  }
}, { shouldMockEvents: true });

await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "recovery-access", sessionId: "recovery-session" }, location.origin);
useAuthStore.setState({
  user: {
    user_id: "recovery-account", user_name: "验收账号", role: "user", account_status: "active",
    email: null, phone: null, gender: null, avatar_url: null, chat_background_url: null,
    theme: "system", theme_accent: "graphite", role_id: null, backend_path: null,
    user_timezone: null, display_timezone: null, is_verified: true, is_active: true,
    created_at: null, last_login_at: null,
  },
  accessToken: "recovery-access", status: "authenticated",
});

function Conversation() {
  const { roleId } = useAppConfig();
  const accountSessionKey = useChatStore(state => state.accountSessionKey);
  const chapterId = useChatStore(state => state.getConversationScope(roleId)?.chapterId ?? 11);
  const loadedRoleId = useChatStore(state => state.loadedRoleId);
  const loadedChapterId = useChatStore(state => state.loadedChapterId);
  const messages = useChatStore(state => state.messages);

  useEffect(() => {
    if (!accountSessionKey || !roleId) return;
    void useChatStore.getState().loadHistory(roleId, undefined, chapterId);
  }, [accountSessionKey, roleId, chapterId]);

  const change = (role: number, chapter: number) => {
    useChatStore.getState().resetConversationScope(role, chapter, `world-${chapter}`);
    if (role !== roleId) persistRuntimeConfig({ roleId: role, roleName: `角色 ${role}` });
  };
  return <>
    <button onClick={() => change(202, 22)}>切换角色</button>
    <button onClick={() => change(roleId, chapterId + 1)}>切换世界线</button>
    <output aria-label="已加载范围">{loadedRoleId}/{loadedChapterId}</output>
    <ul>{messages.map(message => <li key={message.id}>{message.content}</li>)}</ul>
  </>;
}

window.addEventListener("recovery:read-notifications", () => {
  const target = document.getElementById("recorded-notifications");
  if (target) target.textContent = JSON.stringify(submissions);
});
function AuthenticatedConversation() {
  if (!useAccess().can("chat.view")) return null;
  return <AccountRealtimeProvider><Conversation /></AccountRealtimeProvider>;
}
const root = document.getElementById("root");
if (!root) throw new Error("缺少回归页面挂载点");
createRoot(root).render(<MemoryRouter initialEntries={["/chat"]}>
  <AppConfigProvider sessionKey="recovery-session">
    <AccessProvider><AuthenticatedConversation /></AccessProvider>
  </AppConfigProvider>
</MemoryRouter>);
