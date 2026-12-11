import { applyRoleReadReceipts } from "./roleReadReceipts";
import { businessNow } from "~/lib/business-clock";
import type { RolePresenceApiStatus } from "~/lib/api";
import { coerceEpochSeconds, makeAvailablePresence, makeTypingPresence, presenceFromStatusApi } from "./presenceParsing";
import { eventMatchesChapter, eventMatchesLiveScope, inputTypingScopeKey, numericEventId } from "./realtimeScopes";
import { chatStoreRuntime as rt } from "./chatStoreRuntime";
import { captureCurrentChatRequestSession } from "./chatStoreSession";
import type {
  ChatState,
  ChatStoreGet,
  ChatStoreSet,
  HumanizedInputTypingEvent,
  HumanizedReplyFailedEvent,
  HumanizedReplyPartEvent,
  HumanizedReplySilencedEvent,
  HumanizedReplyStoppedEvent,
  HumanizedReplyTypingEvent,
  ProactiveMessageEvent,
} from "./chatStoreTypes";

/** 输入信号未带 expires_at 时的兜底存活时长（秒）。 */
const INPUT_TYPING_FALLBACK_TTL_SECONDS = 8;

export function createChatEventActions(set: ChatStoreSet, get: ChatStoreGet) {
  return {
      appendHumanizedReplyPart: (roleId: number, payload: HumanizedReplyPartEvent, chapterId?: number) => {
        if (!payload || Number(payload.role_id) !== roleId || !eventMatchesChapter(payload.chapter_id, chapterId)) return;
        const content = String(payload.content || payload.message || "").trim();
        const stickerMetadata = payload.sticker_metadata ?? undefined;
        if (!content && !stickerMetadata) return;

        const jobId = Number(payload.job_id);
        const hasJobId = Number.isFinite(jobId);
        const isProactiveContact = payload.source === "proactive_contact";
        const partIndex = Number(payload.part_index);
        const partCount = Number(payload.part_count);
        const hasKnownTotal = Number.isFinite(partCount) && partCount > 0;
        // 整条表达的等待身份保留到最后一段：首段说出后角色不再“正在输入”，但仍有
        // 未投递内容，停止入口必须继续可用。缺少分段总数时才退回按首段收口。
        const isFinalPart = !hasKnownTotal || (Number.isFinite(partIndex) && partIndex + 1 >= partCount);
        const shouldResolveReplyJob = !isProactiveContact && hasJobId && isFinalPart;
        const shouldResolveTypingJob = !isProactiveContact && hasJobId;
        if (shouldResolveReplyJob) {
          rt.terminalJobIds.add(String(jobId));
        }
        if (hasJobId && !isProactiveContact) {
          rt.latestConfirmedJobByRole.set(Number(roleId), jobId);
        }
        const stableMessageId = payload.history_id
          ? String(payload.history_id)
          : isProactiveContact && payload.event_id
            ? `proactive:${payload.event_id}`
            : `humanized:${payload.job_id}:${payload.part_index}`;
        const stableEventId = payload._sse_event_id || payload.event_id || stableMessageId;
        if (rt.seenEventIds.has(stableEventId)) return;
        rt.seenEventIds.add(stableEventId);

        set((state) => {
          const resolveReplyJobIds = (ids: number[]) => shouldResolveReplyJob ? ids.filter((id) => id !== jobId) : ids;
          const resolveTypingJobIds = (ids: number[]) => shouldResolveTypingJob ? ids.filter((id) => id !== jobId) : ids;
          if (state.messages.some((message) => message.id === stableMessageId)) {
            const pendingReplyJobIds = resolveReplyJobIds(state.pendingReplyJobIds);
            return {
              messages: applyRoleReadReceipts(state.messages, payload.read_receipts),
              pendingReplyJobIds,
              isAwaitingHumanizedReply: pendingReplyJobIds.length > 0,
              typingJobIds: resolveTypingJobIds(state.typingJobIds),
            };
          }

          const pendingReplyJobIds = resolveReplyJobIds(state.pendingReplyJobIds);
          const patch: Partial<ChatState> = {
            messages: [
              ...applyRoleReadReceipts(state.messages, payload.read_receipts),
              {
                id: stableMessageId,
                role: "assistant",
                content,
                messageType: payload.message_type === "action" ? "action" : "text",
                interactionMode: payload.interaction_mode ?? undefined,
                timestamp: payload.timestamp,
                jobId: hasJobId ? jobId : undefined,
                chapterId: payload.chapter_id == null ? undefined : Number(payload.chapter_id),
                proactiveEventId: payload.proactive_event_id,
                source: isProactiveContact ? "proactive_contact" : "humanized_reply",
                receivedLive: true,
                metadata: payload.metadata,
                stickerType: payload.sticker_type === "role_sticker" ? "role_sticker" : undefined,
                stickerMetadata,
              },
            ],
            pendingReplyJobIds,
            isAwaitingHumanizedReply: pendingReplyJobIds.length > 0,
            typingJobIds: resolveTypingJobIds(state.typingJobIds),
          };
          if (isFinalPart) {
            patch.rolePresence = makeAvailablePresence(
              isProactiveContact ? "刚刚主动找你" : "刚刚回来了",
              isProactiveContact ? "proactive" : "sse",
            );
          }
          return patch;
        });
      },

      markRoleTyping: (roleId: number, payload: HumanizedReplyTypingEvent, chapterId?: number) => {
        const normalizedRoleId = numericEventId(payload?.role_id);
        const normalizedJobId = numericEventId(payload?.job_id);
        if (
          !payload
          || normalizedRoleId !== roleId
          || normalizedJobId === undefined
          || rt.terminalJobIds.has(String(normalizedJobId))
          || !eventMatchesLiveScope(get(), roleId, payload.chapter_id, payload.lineage_id, chapterId)
        ) return;
        const stableEventId = payload._sse_event_id || payload.event_id || `humanized_typing:${normalizedJobId}`;
        if (rt.seenTypingEventIds.has(stableEventId)) return;
        rt.seenTypingEventIds.add(stableEventId);
        rt.latestConfirmedJobByRole.set(normalizedRoleId, normalizedJobId);

        set((state) => ({
          messages: applyRoleReadReceipts(state.messages, payload.read_receipts),
          typingJobIds: Array.from(new Set([...state.typingJobIds, normalizedJobId])),
          rolePresence: makeTypingPresence("sse"),
        }));
      },

      // 回复被停止 / 取消：清掉该 job 的等待与输入态，不写任何消息行。
      markHumanizedReplyStopped: (roleId: number, payload: HumanizedReplyStoppedEvent, chapterId?: number) => {
        const normalizedRoleId = numericEventId(payload?.role_id);
        if (
          !payload
          || normalizedRoleId !== roleId
          || !eventMatchesLiveScope(get(), roleId, payload.chapter_id, payload.lineage_id, chapterId)
        ) return;
        const stoppedJobId = numericEventId(payload.job_id);
        if (stoppedJobId !== undefined) {
          rt.terminalJobIds.add(String(stoppedJobId));
        }
        const stableEventId = payload._sse_event_id || payload.event_id || `humanized_stopped:${payload.job_id}`;
        if (rt.seenEventIds.has(stableEventId)) return;
        rt.seenEventIds.add(stableEventId);

        set((state) => {
          const pendingReplyJobIds = stoppedJobId === undefined
            ? []
            : state.pendingReplyJobIds.filter((id) => id !== stoppedJobId);
          const typingJobIds = stoppedJobId === undefined
            ? []
            : state.typingJobIds.filter((id) => id !== stoppedJobId);
          return {
            pendingReplyJobIds,
            typingJobIds,
            isAwaitingHumanizedReply: pendingReplyJobIds.length > 0,
            rolePresence: payload.reason === "local_result_uncertain"
              ? { kind: "delayed", label: "回复结果待确认", source: "sse", updatedAt: businessNow() }
              : makeAvailablePresence("刚刚停下了", "sse"),
          };
        });
      },

      // 角色这一轮主动沉默：只清掉该表达的等待与输入态，不写消息、不报错、不算失败。
      markHumanizedReplySilenced: (roleId: number, payload: HumanizedReplySilencedEvent, chapterId?: number) => {
        const normalizedRoleId = numericEventId(payload?.role_id);
        if (
          !payload
          || normalizedRoleId !== roleId
          || !eventMatchesLiveScope(get(), roleId, payload.chapter_id, payload.lineage_id, chapterId)
        ) return;
        const silencedJobId = numericEventId(payload.job_id);
        if (silencedJobId !== undefined) {
          rt.terminalJobIds.add(String(silencedJobId));
        }
        const stableEventId = payload._sse_event_id || payload.event_id || `humanized_silenced:${payload.job_id}`;
        if (rt.seenEventIds.has(stableEventId)) return;
        rt.seenEventIds.add(stableEventId);

        set((state) => {
          const pendingReplyJobIds = silencedJobId === undefined
            ? []
            : state.pendingReplyJobIds.filter((id) => id !== silencedJobId);
          const typingJobIds = silencedJobId === undefined
            ? []
            : state.typingJobIds.filter((id) => id !== silencedJobId);
          return {
            pendingReplyJobIds,
            typingJobIds,
            isAwaitingHumanizedReply: pendingReplyJobIds.length > 0,
            // 沉默既不是故障也不是停下：给出中性说明，避免与失败/停止混成一个状态。
            rolePresence: makeAvailablePresence("这次没有说话", "sse"),
          };
        });
      },

      // 另一台设备 / 会话的短时输入信号：只更新过期表，绝不追加消息或改写角色状态。
      applyInputTyping: (roleId: number, payload: HumanizedInputTypingEvent, chapterId?: number) => {
        const normalizedRoleId = numericEventId(payload?.role_id);
        if (
          !payload
          || normalizedRoleId !== roleId
          || !eventMatchesLiveScope(get(), roleId, payload.chapter_id, payload.lineage_id, chapterId)
        ) return;
        // 本设备自己的输入提示不回灌：只有其他设备/标签页的信号才是节奏输入。
        const senderSessionId = String(payload.sender_session_id || "").trim();
        if (senderSessionId && senderSessionId === (captureCurrentChatRequestSession()?.sessionId || "")) return;
        const typingState = String(payload.state || "typing").toLowerCase();
        const isIdle = typingState === "idle";
        const stableEventId = payload._sse_event_id
          || payload.event_id
          || `input_typing:${roleId}:${payload.chapter_id ?? 0}:${typingState}:${payload.expires_at ?? 0}`;
        if (rt.seenTypingEventIds.has(stableEventId)) return;
        rt.seenTypingEventIds.add(stableEventId);

        const scopeKey = inputTypingScopeKey(roleId, payload.chapter_id, payload.lineage_id);
        const expiresAt = coerceEpochSeconds(payload.expires_at)
          ?? businessNow() / 1000 + INPUT_TYPING_FALLBACK_TTL_SECONDS;
        set((state) => {
          const inputTypingByScope = { ...state.inputTypingByScope };
          if (isIdle) delete inputTypingByScope[scopeKey];
          else inputTypingByScope[scopeKey] = expiresAt;
          // 用户输入信号只作为节奏输入：角色生成、投递、等待与沉默各有自己的状态，
          // 不能用“我在输入”冒充角色正在输入。
          return { inputTypingByScope };
        });
      },

      // 过期清理：输入信号是短时的，到点后自动撤下，避免留下假“正在输入”。
      expireInputTyping: (roleId: number) => {
        const nowSeconds = businessNow() / 1000;
        set((state) => {
          const prefix = `${Number(roleId)}:`;
          const inputTypingByScope = { ...state.inputTypingByScope };
          let removed = false;
          for (const [key, until] of Object.entries(inputTypingByScope)) {
            if (key.startsWith(prefix) && until <= nowSeconds) {
              delete inputTypingByScope[key];
              removed = true;
            }
          }
          if (!removed) return {} as Partial<ChatState>;
          const stillTyping = Object.keys(inputTypingByScope).some((key) => key.startsWith(prefix));
          const activeRoleId = state.requestedRoleId ?? state.loadedRoleId;
          const canDropPresence = activeRoleId === Number(roleId)
            && !stillTyping
            && state.typingJobIds.length === 0
            && state.rolePresence.kind === "typing";
          return {
            inputTypingByScope,
            ...(canDropPresence ? { rolePresence: makeAvailablePresence() } : {}),
          };
        });
      },

      // 页面失活、连接断开或作用域切换：立即撤下该角色的用户输入信号，不等 TTL。
      clearInputTyping: (roleId: number) => {
        const prefix = `${Number(roleId)}:`;
        set((state) => {
          const inputTypingByScope = { ...state.inputTypingByScope };
          let removed = false;
          for (const key of Object.keys(inputTypingByScope)) {
            if (!key.startsWith(prefix)) continue;
            delete inputTypingByScope[key];
            removed = true;
          }
          return removed ? { inputTypingByScope } : {};
        });
      },

      // 生成/投递失败终态：清掉该 job 的等待态并把对应用户消息标为未送达。
      markHumanizedReplyFailed: (roleId: number, payload: HumanizedReplyFailedEvent, chapterId?: number) => {
        const normalizedRoleId = numericEventId(payload?.role_id);
        const normalizedJobId = numericEventId(payload?.job_id);
        if (
          !payload
          || normalizedRoleId !== roleId
          || normalizedJobId === undefined
          || !eventMatchesLiveScope(get(), roleId, payload.chapter_id, payload.lineage_id, chapterId)
        ) return;
        rt.terminalJobIds.add(String(normalizedJobId));
        const stableEventId = payload._sse_event_id || payload.event_id || `humanized_failed:${normalizedJobId}`;
        if (rt.seenEventIds.has(stableEventId)) return;
        rt.seenEventIds.add(stableEventId);

        set((state) => {
          const pendingReplyJobIds = state.pendingReplyJobIds.filter((id) => id !== normalizedJobId);
          const typingJobIds = state.typingJobIds.filter((id) => id !== normalizedJobId);
          const sourceMessageIds = new Set((payload.source_message_ids || []).map(String));
          return {
            messages: state.messages.map((message) =>
              message.role === "user" && (message.jobId === normalizedJobId || sourceMessageIds.has(message.id))
                ? { ...message, jobId: normalizedJobId, deliveryState: "failed", replyErrorCode: payload.error_code }
                : message
            ),
            pendingReplyJobIds,
            isAwaitingHumanizedReply: pendingReplyJobIds.length > 0,
            typingJobIds,
            rolePresence: pendingReplyJobIds.length > 0
              ? state.rolePresence
              : {
                  kind: "delayed",
                  label: "刚才没接上回复",
                  detail: "可以点消息旁边处理",
                  source: "sse",
                  updatedAt: Date.now(),
                },
            error: null,
          };
        });
      },

      appendProactiveMessage: (roleId: number, payload: ProactiveMessageEvent, chapterId?: number) => {
        if (!payload || Number(payload.role_id) !== roleId || !eventMatchesChapter(payload.chapter_id, chapterId)) return;
        const content = String(payload.message || payload.content || "").trim();
        if (!content) return;

        const stableMessageId = payload.history_id
          ? String(payload.history_id)
          : payload.event_id
            ? `proactive:${payload.event_id}`
            : `proactive:${roleId}:${payload.timestamp || Date.now()}:${content}`;
        const stableEventId = payload._sse_event_id || payload.event_id || stableMessageId;
        if (rt.seenEventIds.has(stableEventId)) return;
        rt.seenEventIds.add(stableEventId);

        set((state) => {
          const rolePresence = makeAvailablePresence("刚刚主动找你", "proactive");
          if (state.messages.some((message) => message.id === stableMessageId)) {
            return { rolePresence };
          }
          return {
            messages: [
              ...state.messages,
              {
                id: stableMessageId,
                role: "assistant",
                content,
                timestamp: payload.timestamp,
                chapterId: payload.chapter_id == null ? undefined : Number(payload.chapter_id),
                proactiveEventId: payload.proactive_event_id,
                source: "proactive_contact",
                receivedLive: true,
                metadata: payload.metadata,
              },
            ],
            rolePresence,
          };
        });
      },

      applyRolePresenceStatus: (payload: RolePresenceApiStatus | null) => {
        const presence = presenceFromStatusApi(payload);
        set((state) => {
          const roleId = state.requestedRoleId ?? state.loadedRoleId;
          if (roleId && payload?.role_id != null && Number(payload.role_id) !== roleId) return {};
          return { rolePresence: {
            ...presence,
            ...(state.isAwaitingHumanizedReply && state.rolePresence.until
              ? { until: state.rolePresence.until, detail: state.rolePresence.detail }
              : {}),
          } };
        });
      },

  };
}
