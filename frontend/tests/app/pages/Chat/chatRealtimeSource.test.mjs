import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const chatSource = readSourceFamily(resolve(__dirname, "../../../../app/pages/Chat/Chat.tsx"), "utf8");
const mainLayoutSource = readSourceFamily(resolve(__dirname, "../../../../app/components/layout/MainLayout.tsx"), "utf8");
const realtimeSource = readSourceFamily(resolve(__dirname, "../../../../app/realtime/AccountRealtimeProvider.tsx"), "utf8");
const lifeRefreshSource = readFileSync(resolve(__dirname, "../../../../app/pages/Chat/useChatLifeSnapshot.ts"), "utf8");
const apiSource = readSourceFamily(resolve(__dirname, "../../../../app/lib/api/chat.ts"), "utf8");
const authenticatedSseSource = readSourceFamily(resolve(__dirname, "../../../../app/lib/authenticated-sse.ts"), "utf8");
const chatStoreSource = readSourceFamily(resolve(__dirname, "../../../../app/stores/chatStore.ts"), "utf8");
const sseEventTypesSource = readSourceFamily(resolve(__dirname, "../../../../app/sse/eventTypes.ts"), "utf8");
const composerSource = readSourceFamily(resolve(__dirname, "../../../../app/components/chat/ChatComposer.tsx"), "utf8");

test("chat page does not poll proactive pending messages", () => {
  assert.doesNotMatch(chatSource, /getPending/);
  assert.doesNotMatch(chatSource, /\/proactive\/pending/);
});

test("authenticated shell owns one account SSE connection", () => {
  assert.match(realtimeSource, /connectAuthenticatedSse/);
  assert.doesNotMatch(chatSource, /new EventSource\(/);
  assert.match(authenticatedSseSource, /\/api\/events\/stream/);
  assert.match(authenticatedSseSource, /Authorization:\s*`Bearer/);
  assert.match(realtimeSource, /connection\?\.close\(\)/);
  assert.match(mainLayoutSource, /AccountRealtimeProvider/);
});

test("chat page receives humanized typing as a presence signal through SSE", () => {
  assert.match(realtimeSource, /SSE_EVENT_TYPES\.humanizedReplyTyping/);
  assert.match(realtimeSource, /markRoleTyping/);
});

test("chat page receives proactive messages through SSE without proactive polling", () => {
  assert.match(realtimeSource, /appendProactiveMessage/);
  assert.match(realtimeSource, /markRealtimeUnread/);
});

test("role presence has one source of truth in the compact top indicator", () => {
  assert.doesNotMatch(chatSource, /chat-role-status-pill/);
  assert.doesNotMatch(chatSource, /chat-role-delay-hint/);
  assert.doesNotMatch(chatSource, /formatLastActive/);
  assert.match(mainLayoutSource, /selectRolePresence/);
  assert.match(mainLayoutSource, /data-role-status-kind/);
  assert.match(mainLayoutSource, /roleLabel/);
  assert.match(mainLayoutSource, /compactRoleStatusLabel/);
  assert.doesNotMatch(mainLayoutSource, /rolePresence\.label/);
  assert.match(mainLayoutSource, /className="chat-role-notch"/);
  assert.match(mainLayoutSource, /chat-role-notch-status/);
  assert.match(mainLayoutSource, /chat-role-notch-name/);
  assert.doesNotMatch(mainLayoutSource, /chat-role-notch-separator/);
  assert.doesNotMatch(mainLayoutSource, /chat-role-notch-label/);
  assert.doesNotMatch(mainLayoutSource, /to="\/schedule"[\s\S]*className="chat-role-notch"/);
});

test("life details open from the role header while the schedule remains reachable", () => {
  assert.match(chatSource, /to="\/schedule"/);
  assert.match(chatSource, /查看近况与日程/);
  assert.match(chatSource, /查看完整日程/);
  assert.match(mainLayoutSource, /<ChatRoleNotch[\s\S]*<ChatActivitySheet/);
  assert.doesNotMatch(chatSource, /<ChatActivitySheet/);
});

test("chat page keeps proactive contact reasons behind a subtle on-demand control", () => {
  assert.match(chatSource, /isProactiveContactMessage/);
  assert.match(chatSource, /proactiveContactReason/);
  assert.match(chatSource, /aria-label="查看这次主动联系的原因与反馈"/);
  assert.doesNotMatch(chatSource, /chat-proactive-contact-hint/);
});

test("chat page fetches optional role presence status without blocking chat", () => {
  assert.match(lifeRefreshSource, /fetchRolePresenceStatus/);
  assert.match(lifeRefreshSource, /applyRolePresenceStatus/);
  assert.match(apiSource, /catch\s*\{/);
  assert.match(apiSource, /\/proactive\/status/);
  assert.match(apiSource, /\/schedule\/today/);
  assert.match(apiSource, /result\.current/);
  assert.match(apiSource, /return null/);
});

test("chat page does not reconnect SSE on scroll (C1)", () => {
  // 滚动位置改用 ref，不再进入 SSE effect 依赖数组
  assert.match(chatSource, /isAtBottomRef/);
  assert.doesNotMatch(chatSource, /config\.roleId, isAtBottom, scrollToBottom\]/);
});

test("chat page reconciles history on reconnect / visibility / online (C2)", () => {
  assert.match(chatSource, /reconcileHistory/);
  assert.match(chatSource, /visibilitychange/);
  assert.match(chatSource, /addEventListener\("online"/);
});

test("chat refresh status keeps WCAG-readable foreground contrast", () => {
  const refreshStatusStart = chatSource.indexOf("isRefreshing && !isBooting");
  const refreshStatus = chatSource.slice(refreshStatusStart, refreshStatusStart + 500);
  assert.match(refreshStatus, /text-muted-foreground(?:\s|\")/);
  assert.doesNotMatch(refreshStatus, /text-muted-foreground\/45/);
});

test("chat rows expose durable reply-job identity for exact delivery reconciliation", () => {
  assert.match(chatSource, /data-message-job-id=/);
  assert.match(chatSource, /typeof msg\.jobId === "number"/);
});

test("account realtime routes failures to the open chat and chat keeps its watchdog (D)", () => {
  assert.match(realtimeSource, /SSE_EVENT_TYPES\.humanizedReplyFailed/);
  assert.match(realtimeSource, /markHumanizedReplyFailed/);
  assert.match(chatSource, /MISSED_TERMINAL_RECONCILE_MS\s*=\s*15\s*\*\s*1000/);
  assert.match(chatSource, /setInterval\(\(\)\s*=>\s*\{/);
  assert.match(chatSource, /clearInterval\(timer\)/);
  assert.match(chatSource, /void reconcileHistory\(roleId, conversationChapterId\)/);
  assert.match(chatSource, /resolveStuckAwaiting/);
  assert.match(chatSource, /回复失败，点击处理/);
  assert.match(chatSource, /发送失败，点击处理/);
  assert.match(chatSource, /pendingFailedMessage/);
  assert.match(chatSource, /处理回复失败的消息/);
  assert.match(chatSource, /处理发送失败的消息/);
});

test("chat page stops in-flight replies and reports cross-device typing (A5)", () => {
  // SSE 事件名与账号 / 作用域路由
  assert.match(sseEventTypesSource, /humanizedReplyStopped:\s*"humanized_reply_stopped"/);
  assert.match(sseEventTypesSource, /humanizedInputTyping:\s*"humanized_input_typing"/);
  assert.match(realtimeSource, /SSE_EVENT_TYPES\.humanizedReplyStopped/);
  assert.match(realtimeSource, /markHumanizedReplyStopped/);
  assert.match(realtimeSource, /SSE_EVENT_TYPES\.humanizedInputTyping/);
  assert.match(realtimeSource, /applyInputTyping/);
  // 停止 / 输入信号 API 走同一套会话围栏
  assert.match(apiSource, /stopReply\(\{/);
  assert.match(apiSource, /request<ChatStopAck>\("\/chat\/stop"/);
  assert.match(apiSource, /expectedSessionId/);
  assert.match(apiSource, /sendTyping\(\{/);
  assert.match(apiSource, /request<ChatTypingAck>\("\/chat\/typing"/);
  // 不渲染“停止回复”按钮，发送入口始终留给用户补发消息且不禁用输入
  assert.doesNotMatch(composerSource, /aria-label="停止回复"/);
  assert.doesNotMatch(chatSource, /onStop=\{/);
  assert.match(chatSource, /onBlur=\{stopTypingSignals\.handleComposerBlur\}/);
  assert.match(chatSource, /stopTypingSignals\.handleDraftChange\(/);
  assert.match(chatSource, /stopTypingSignals\.handleSent\(\)/);
  assert.match(chatSource, /createTypingSignalThrottle/);
  assert.doesNotMatch(chatSource, /disabled=\{isAwaitingHumanizedReply/);
  // M4：输入信号带发送方会话、页面生命周期清理、沉默终态与停止/补充双入口
  assert.match(sseEventTypesSource, /humanizedReplySilenced:\s*"humanized_reply_silenced"/);
  assert.match(realtimeSource, /markHumanizedReplySilenced/);
  assert.match(chatSource, /clearInputTyping/);
  assert.match(chatSource, /addEventListener\("pagehide", deactivate\)/);
  assert.match(chatSource, /addEventListener\("visibilitychange", onVisibilityChange\)/);
  assert.match(composerSource, /aria-label="发送"/);
  // R2：停止请求绑定点击时认定的表达身份
  assert.match(apiSource, /job_id: jobId/);
  assert.match(apiSource, /jobId\?: number/);
  assert.match(chatStoreSource, /resolveStopTargetJobId/);
  // U1/U4：世界切换原子切换作用域；刷新/重连从持久任务事实恢复等待与停止入口
  assert.match(chatStoreSource, /resetConversationScope/);
  assert.match(chatStoreSource, /hydrateActiveReply/);
  assert.match(apiSource, /fetchActiveReply/);
  assert.match(apiSource, /"\/chat\/active-reply"/);
  assert.match(realtimeSource, /hydrateActiveReply/);
});

test("account realtime exposes world-state changes for route-local refresh", () => {
  assert.match(sseEventTypesSource, /worldStateChanged:\s*"world_state_changed"/);
  assert.match(realtimeSource, /new CustomEvent\("t2-world-state-changed"/);
});

// 初次历史读取遇到发送回执时会被 superseded；发送结束必须再次触发读取。
test("history hydration resumes when an in-flight send settles", () => {
  const source = readFileSync(resolve(__dirname, "../../../../app/pages/Chat/useChatReadCursor.ts"), "utf8");
  assert.match(source, /if \(!config\.remoteReady \|\| !config\.roleId \|\| isSending\) return/);
  assert.match(source, /\[accountSessionKey, config\.remoteReady, config\.roleId, conversationChapterId, isSending,/);
});
