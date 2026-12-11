import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AccessProvider } from "~/features/access/AccessProvider";
import { AppConfigProvider } from "~/hooks/useAppConfig";
import { setStoredAuthTokens } from "~/lib/auth-tokens";
import { loadRuntimeConfig } from "~/lib/runtime-config";
import { useAuthStore } from "~/stores/authStore";
import { InteractionModePicker, type InteractionMode } from "~/components/role/InteractionModePicker";
import { ChatPageView } from "~/pages/Chat/ChatView";
import type { ChatPageViewScope } from "~/pages/Chat/Chat";
import { useChatStore } from "~/stores/chatStore";
import { useRoleStore } from "~/stores/roleStore";
import { useQuotedReply } from "~/components/chat/useQuotedReply";
import { relationshipApi } from "~/lib/api";
import "~/app.css";

// 离线验收真实视图组件；不调用模型或保存账号数据。
window.fetch = async (input, init) => {
  const { pathname } = new URL(String(input), location.origin);
  if (pathname === "/t2-config.json") return Response.json({ backendPath: location.origin });
  if (pathname === "/api/access/me") return Response.json({ code: 200, data: { permissions: ["chat.view", "chat.send", "chat.stickers.view"], menus: [] } });
  if (pathname === "/api/system/config" && init?.method === "POST") return Response.json({ code: 200, data: { role_id: 42 } });
  throw new Error(`合成夹具拒绝请求 ${pathname}`);
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "interaction-fixture", sessionId: "interaction-session" }, location.origin);
useAuthStore.setState({ user: { user_id: "interaction-fixture" } as never, accessToken: "interaction-fixture" });
relationshipApi.fetchAggregate = async () => ({ valence: 0, arousal: 0, control: 0, trust: 0, distance: 0, boundary: 0,
  stage: "acquaintance", relationship_track: "companion", allow_intimate_relationship: false,
  total_messages: 3, first_met_at: null, last_active_at: null, last_updated_at: null });
useRoleStore.setState({ roles: [{ role_id: 42, role_name: "青子" }] });
useChatStore.setState({ loadedRoleId: 42, loadedChapterId: 1, requestedRoleId: 42, requestedChapterId: 1, hasMore: false,
  messages: [
    { id: "1", role: "user", content: "今天的天气很好。", interactionMode: "remote", deliveryState: "sent" },
    { id: "2", role: "assistant", content: "她将手中的书放回书架，转过身来。", messageType: "action", interactionMode: "scene", deliveryState: "sent" },
    { id: "3", role: "assistant", content: "要出去走走吗？", messageType: "text", interactionMode: "scene", deliveryState: "sent" },
  ],
});

function Fixture() {
  const [mode, setMode] = useState<InteractionMode>("scene");
  const [composerMessageType, setComposerMessageType] = useState<"text" | "action">("text");
  const messages = useChatStore(state => state.messages);
  const quotedReply = useQuotedReply("fixture");
  const scrollRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const revision = useRef({});
  const scope = {
    config: { roleId: 42, remoteReady: true, backendPath: "", companionName: "你" },
    features: {}, user: null, displayTimezone: "Asia/Shanghai", messages, sceneMode: mode === "scene",
    composerMessageType, setComposerMessageType,
    setConversationDraft: useChatStore.getState().setConversationDraft,
    migrateConversationDraft: useChatStore.getState().migrateConversationDraft,
    conversationDraftKey: "fixture", activeConversationDraftKey: "fixture",
    conversationEditScopeKey: "fixture", composerEditRevisionByConversationRef: revision,
    quotedReply, scrollRef, endRef, isAtBottom: true, newAssistantMessageCount: 0, isBooting: false, isSending: false, isRefreshing: false,
    hasMore: false, error: null, showChatSkeleton: false, pendingFailedMessage: null, pendingProactiveFeedback: null,
    proactiveFeedbackState: { kind: "idle" }, roleDisplayName: "青子", userAvatarUrl: "", roleAvatarUrl: "",
    handleLoadMore() {}, handleScroll() {}, handleRevealNewMessages() {},
    handleSend(
      input: string,
      setComposerInput: (value: string) => void,
      _inputRef?: unknown,
      actionInput = "",
      setComposerActionInput?: (value: string) => void,
    ) {
      const next = [...messages];
      if (mode === "scene" && actionInput.trim()) {
        next.push({
          id: String(100 + next.length),
          role: "user",
          content: actionInput,
          messageType: "action",
          interactionMode: mode,
          deliveryState: "sent",
          replyTo: quotedReply.quote,
        });
        setComposerActionInput?.("");
      }
      if (input.trim()) {
        next.push({
          id: String(100 + next.length),
          role: "user",
          content: input,
          messageType: "text",
          interactionMode: mode,
          deliveryState: "sent",
          replyTo: next.length === messages.length ? quotedReply.quote : undefined,
        });
        setComposerInput("");
      }
      if (next.length === messages.length) return;
      useChatStore.setState({ messages: next });
      quotedReply.select();
    },
    handleSendSticker() {}, handleRetryFailedMessage() {}, handleDeleteFailedMessage() {}, handleProactiveFeedback() {},
    setPendingFailedMessage() {}, setPendingProactiveFeedback() {}, setProactiveFeedbackState() {},
    stopTypingSignals: { handleComposerBlur() {}, handleDraftChange() {} },
  } as unknown as ChatPageViewScope;
  return <main style={{ height: "100dvh", maxWidth: 1000, margin: "auto", display: "flex", flexDirection: "column", background: "var(--t2-chat-canvas)" }}>
    <header style={{ padding: "12px 20px", background: "var(--t2-panel)" }}>
      <InteractionModePicker value={mode} onChange={setMode} />
    </header>
    <ChatPageView scope={scope} />
  </main>;
}
createRoot(document.getElementById("root")!).render(<MemoryRouter><AppConfigProvider sessionKey="interaction-session"><AccessProvider><Fixture /></AccessProvider></AppConfigProvider></MemoryRouter>);
