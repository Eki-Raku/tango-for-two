import { subscribeVisibleResume } from "~/lib/visible-resume";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { useLocation } from "react-router";
import { useAccess } from "~/features/access/AccessProvider";

import { useAppConfig } from "~/hooks/useAppConfig";
import { publicBrand } from "~/branding/publicBrand";
import { createAccountSessionKey } from "~/lib/account-scope";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { connectAuthenticatedSse } from "~/lib/authenticated-sse";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { connectLocalChatRealtime } from "./localChatRealtime";
import type { RawSseEvent } from "~/sse/eventTypes";
import { usesAndroidNativeSession } from "~/lib/android-native-session";
import { setNativeNotificationScope, NATIVE_NOTIFICATION_PERMISSION_EVENT } from "~/lib/nativeNotifications";
import { notifyHumanizedReply } from "~/lib/runtime-config";
import { notificationAccountScope, notificationRoundKey, type NotificationTarget } from "./notificationTarget";
import { chatApi } from "~/lib/api";
import { accountRealtimeRoute } from "./accountRealtimeRouting";
import { SSE_EVENT_TYPES } from "~/sse/eventTypes";
import { selectAuthUser, selectRoles, useAuthStore, useChatStore, useRoleStore } from "~/stores";
import { notificationPreview } from "./notificationPrivacy";
import { clearDocumentUnreadSignal, signalDocumentUnread } from "./documentUnreadSignal";
import { useAccountNotificationPrivacy } from "./useAccountNotificationPrivacy";
import type {
  HumanizedInputTypingEvent,
  HumanizedReplyFailedEvent,
  HumanizedReplyPartEvent,
  HumanizedReplySilencedEvent,
  HumanizedReplyStoppedEvent,
  HumanizedReplyTypingEvent,
  ProactiveMessageEvent,
} from "~/stores/chatStore";

type AccountRealtimeProviderProps = { children: ReactNode };

function isChatRoute(pathname: string): boolean {
  return pathname === "/" || pathname.startsWith("/chat");
}

/**
 * The account owns exactly one event stream.  Chat remains responsible for
 * rendering/history, while this layer routes a live signal to the currently
 * opened conversation or records an unread marker for another role.
 */
export function AccountRealtimeProvider({ children }: AccountRealtimeProviderProps) {
  const config = useAppConfig();
  const access = useAccess();
  const location = useLocation();
  const user = useAuthStore(selectAuthUser);
  const roles = useRoleStore(selectRoles);
  const currentRoleIdRef = useRef(0);
  const currentRoleNameRef = useRef("");
  const chatRouteRef = useRef(false);
  const roleNamesRef = useRef(new Map<number, string>());
  const notificationRoundsRef = useRef(new Map<string, number>());
  const notificationQueueRef = useRef(Promise.resolve());
  const chatRealtimeAllowed = Boolean(user) && access.can("chat.view");
  const local = localGameReadsEnabled();
  const sessionId = getStoredAuthTokens().sessionId;
  const connectedScopeKey = createAccountSessionKey({
    backendPath: config.backendPath,
    accountId: user?.user_id,
    sessionId,
  });

  currentRoleIdRef.current = Number(config.roleId || 0);
  currentRoleNameRef.current = config.roleName;
  chatRouteRef.current = chatRealtimeAllowed && isChatRoute(location.pathname);
  roleNamesRef.current = useMemo(() => new Map(roles.map((role) => [Number(role.role_id), role.role_name])), [roles]);

  const { previewLevelRef: notificationPreviewLevelRef, nativePlatformRef } = useAccountNotificationPrivacy({
    backendPath: config.backendPath, accountId: user?.user_id ? String(user.user_id) : "",
    sessionId, ready: config.remoteReady, allowed: chatRealtimeAllowed, local, connectedScopeKey, roleNamesRef,
  });
  useEffect(() => { notificationRoundsRef.current.clear(); }, [connectedScopeKey]);

  useEffect(() => {
    if (!config.remoteReady || !config.backendPath || !user?.user_id) return;
    let active = true;
    if (!chatRealtimeAllowed) clearDocumentUnreadSignal();
    const store = useChatStore.getState();
    store.setRealtimeEventScope(
      config.backendPath,
      String(user.user_id),
      sessionId,
    );
    const refreshUnreadSummary = () => {
      if (!active || !chatRealtimeAllowed) return;
      const hydrationToken = useChatStore.getState().beginUnreadSummaryHydration();
      return chatApi.fetchUnreadSummary(config.backendPath, { expectedSessionId: sessionId })
        .then((summary) => { if (active) useChatStore.getState().hydrateUnreadSummary(summary, hydrationToken); })
        .catch(() => {
          // Durable history remains the authority; do not clear an existing
          // in-memory indicator merely because a transient summary request fails.
        });
    };
    if (!local) refreshUnreadSummary();
    const unsubscribeResume = subscribeVisibleResume(() => { void refreshUnreadSummary(); });
    const publishSseState = (connected: boolean, reconnecting: boolean) => {
      window.dispatchEvent(new CustomEvent("t2-sse-connection-state", {
        detail: { connected, reconnecting },
      }));
    };
    const submitNotice = (roleId: number, chapterId: number, lineageId: string, roundKey: string,
      latestHistoryId: number | undefined, notificationBody: string, expiresAt?: number) => {
      const previewLevel = notificationPreviewLevelRef.current;
      const target: NotificationTarget = {
        scope: notificationAccountScope(config.backendPath, String(user.user_id)),
        roleId, chapterId, lineageId, roundKey,
      };
      const identity = JSON.stringify(target);
      const sharedNoticeBlocked = () => expiresAt !== undefined
        && (expiresAt <= Date.now() / 1000 || (!document.hidden && document.hasFocus()));
      // Opening chat directly does not load the role-list editor store.
      const roleName = roleNamesRef.current.get(roleId)
        || (currentRoleIdRef.current === roleId ? currentRoleNameRef.current : "")
        || publicBrand.public_name;
      const preview = notificationPreview(previewLevel, publicBrand.public_name, roleName, notificationBody);
      if (!preview) return;
      const { title, body } = preview;
      // Serialize parts so a slower first submission cannot overwrite the
      // latest text. No automatic retries or additional model/API calls.
      notificationQueueRef.current = notificationQueueRef.current.catch(() => {}).then(async () => {
        if (!active || useChatStore.getState().accountSessionKey !== connectedScopeKey
          || notificationPreviewLevelRef.current !== previewLevel || sharedNoticeBlocked()) return;
        const previousHistory = notificationRoundsRef.current.get(identity);
        if (previousHistory !== undefined && latestHistoryId !== undefined && previousHistory >= latestHistoryId) return;
        await setNativeNotificationScope(target.scope);
        if (!active || useChatStore.getState().accountSessionKey !== connectedScopeKey
          || notificationPreviewLevelRef.current !== previewLevel || sharedNoticeBlocked()) return;
        const delivery = await notifyHumanizedReply(title, body, target, previousHistory !== undefined);
        if (delivery === "sent" && active) {
          notificationRoundsRef.current.set(identity, latestHistoryId || 0);
          if (notificationRoundsRef.current.size > 512) notificationRoundsRef.current.delete(notificationRoundsRef.current.keys().next().value!);
        }
        if (delivery !== "denied" && delivery !== "permission_required") return;
        window.dispatchEvent(new CustomEvent(NATIVE_NOTIFICATION_PERMISSION_EVENT, {
          detail: { permission: delivery === "denied" ? "denied" : "prompt" },
        }));
      });
    };

    const deliver = (event: Extract<NonNullable<ReturnType<typeof accountRealtimeRoute>>, { kind: "delivery" }>) => {
      const { roleId, eventId, chapterId, lineageId, historyId: latestHistoryId, proactive,
        isCurrentConversation, payload: notificationPayload, notificationBody } = event;
      if (isCurrentConversation) {
        const current = useChatStore.getState();
        current.adoptRealtimeConversationLineage(roleId, chapterId, lineageId, latestHistoryId);
        if (proactive) current.appendProactiveMessage(roleId, notificationPayload as ProactiveMessageEvent, chapterId);
        else current.appendHumanizedReplyPart(roleId, notificationPayload as HumanizedReplyPartEvent, chapterId);
      }
      const isNewUnreadFact = useChatStore.getState().markRealtimeUnread(
        roleId,
        eventId,
        chapterId,
        lineageId,
        latestHistoryId,
      );
      if (!isNewUnreadFact) return;
      if (notificationPreviewLevelRef.current === "off") return;
      signalDocumentUnread();
      if (typeof document !== "undefined" && (document.hidden || (nativePlatformRef.current && !document.hasFocus()))) {
        const platform = nativePlatformRef.current;
        if ((local && !proactive) || !platform || usesAndroidNativeSession() || (platform === "android" && notificationPayload.mobile_notification_suppressed === true)) return;
        const roundKey = notificationRoundKey(notificationPayload, proactive);
        if (roundKey) submitNotice(roleId, chapterId, lineageId, roundKey, latestHistoryId, notificationBody);
      }
    };

    publishSseState(false, true);
    const reconcileActiveConversation = () => {
      if (!active || useChatStore.getState().accountSessionKey !== connectedScopeKey) return;
      void refreshUnreadSummary();
      if (!chatRouteRef.current || currentRoleIdRef.current <= 0) return;
      const roleId = currentRoleIdRef.current;
      const liveScope = useChatStore.getState().getConversationScope(roleId);
      void useChatStore.getState().reconcileHistory(roleId, liveScope?.chapterId).then(() => {
        if (!active || !chatRouteRef.current || currentRoleIdRef.current !== roleId
          || useChatStore.getState().getConversationScope(roleId)?.chapterId !== liveScope?.chapterId) return;
        // Recover the pending reply identity from the durable task state.
        void useChatStore.getState().hydrateActiveReply(roleId, liveScope?.chapterId);
      });
    };
    const callbacks = {
      backendPath: config.backendPath,
      onEvent: (rawEvent: RawSseEvent) => {
        const current = useChatStore.getState();
        if (!active || current.accountSessionKey !== connectedScopeKey) return;
        const role = currentRoleIdRef.current;
        const event = accountRealtimeRoute(rawEvent, {
          accountId: String(user.user_id), chatAllowed: chatRealtimeAllowed,
          chatOpen: chatRouteRef.current, roleId: role, conversation: current.getConversationScope(role),
        });
        if (!event) return;
        if (event.kind === "world") {
          window.dispatchEvent(new CustomEvent("t2-world-state-changed", { detail: event.detail }));
          return;
        }
        if (event.kind === "delivery") {
          deliver(event);
          return;
        }
        const { roleId, chapterId, lineageId, type, payload } = event;
        current.adoptRealtimeConversationLineage(roleId, chapterId, lineageId);
        switch (type) {
          case SSE_EVENT_TYPES.humanizedReplyTyping:
            current.markRoleTyping(roleId, payload as HumanizedReplyTypingEvent, chapterId);
            break;
          case SSE_EVENT_TYPES.humanizedReplyFailed:
            current.markHumanizedReplyFailed(roleId, payload as HumanizedReplyFailedEvent, chapterId);
            break;
          case SSE_EVENT_TYPES.humanizedReplyStopped:
            current.markHumanizedReplyStopped(roleId, payload as HumanizedReplyStoppedEvent, chapterId);
            break;
          case SSE_EVENT_TYPES.humanizedReplySilenced:
            current.markHumanizedReplySilenced(roleId, payload as HumanizedReplySilencedEvent, chapterId);
            break;
          case SSE_EVENT_TYPES.humanizedInputTyping:
            current.applyInputTyping(roleId, payload as HumanizedInputTypingEvent, chapterId);
            break;
        }
      },
      onOpen: () => {
        if (!active) return;
        if (useChatStore.getState().accountSessionKey !== connectedScopeKey) return;
        publishSseState(true, false);
        reconcileActiveConversation();
      },
      onReconnecting: () => {
        if (!active || useChatStore.getState().accountSessionKey !== connectedScopeKey) return;
        publishSseState(false, true);
        // 断线时输入信号不可信：本地立即撤下，重连后由新事件重建。
        if (currentRoleIdRef.current > 0) {
          useChatStore.getState().clearInputTyping(currentRoleIdRef.current);
        }
      },
    };
    const connection = local
      ? chatRealtimeAllowed ? connectLocalChatRealtime({
        ...callbacks, accountId: String(user.user_id), sessionId,
        onSharedMessagesChanged: reconcileActiveConversation,
        onSharedRolesChanged: () => {
          if (!active || useChatStore.getState().accountSessionKey !== connectedScopeKey) return;
          void useRoleStore.getState().loadRoles();
        },
        onSharedContact: (contact) => {
          if ((nativePlatformRef.current !== "macos" && nativePlatformRef.current !== "windows") || notificationPreviewLevelRef.current === "off"
            || (!document.hidden && document.hasFocus()) || contact.expiresAt <= Date.now() / 1000) return;
          submitNotice(contact.roleId, contact.chapterId, contact.lineageId, `proactive:history:${contact.historyId}`,
            contact.historyId, contact.body, contact.expiresAt);
        },
        onSharedContentChanged: (roleId) => {
          if (!active || useChatStore.getState().accountSessionKey !== connectedScopeKey) return;
          window.dispatchEvent(new CustomEvent("t2-world-state-changed", {
            detail: { roleId, kinds: ["timeline"] },
          }));
        },
      }) : undefined
      : connectAuthenticatedSse(callbacks);
    return () => {
      active = false;
      unsubscribeResume();
      publishSseState(false, false);
      connection?.close();
    };
  }, [chatRealtimeAllowed, config.backendPath, config.remoteReady, connectedScopeKey, local, nativePlatformRef, notificationPreviewLevelRef, sessionId, user?.user_id]);

  return children;
}
