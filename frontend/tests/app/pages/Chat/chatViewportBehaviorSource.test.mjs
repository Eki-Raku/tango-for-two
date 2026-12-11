import assert from "node:assert/strict";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

const chatSource = readSourceFamily(new URL("../../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");

test("fresh history advances the explicit persisted cursor only while visible and pinned to bottom", () => {
  assert.match(chatSource, /result\.status === "fresh_success"/);
  assert.match(chatSource, /result\.latestHistoryId/);
  assert.match(chatSource, /pendingReadCursorRef/);
  assert.match(chatSource, /activeReadScopeRef/);
  assert.match(chatSource, /mergePendingReadCursor/);
  assert.match(chatSource, /document\.visibilityState === "visible"/);
  assert.match(chatSource, /isAtBottomRef\.current/);
  assert.match(
    chatSource,
    /advanceReadCursorAfterFreshHistory\([\s\S]*?roleId[\s\S]*?chapterId[\s\S]*?latestHistoryId/,
  );
  assert.match(chatSource, /const resolvedChapterId = pending\.chapterId \|\| liveChapterId/);
  assert.match(chatSource, /if \(!resolvedChapterId\) return;/);
  assert.match(chatSource, /conversationChapterId[\s\S]*?mergePendingReadCursor[\s\S]*?flushPendingReadCursor\(\)/);
});

test("new assistant messages stay anchored or accumulate behind a new-message button", () => {
  assert.match(chatSource, /newAssistantMessageCount/);
  assert.match(chatSource, /setNewAssistantMessageCount/);
  assert.match(chatSource, /isAtBottomRef\.current[\s\S]*?scrollToBottom/);
  assert.match(chatSource, /\{newAssistantMessageCount\} 条新消息/);
  assert.match(chatSource, /handleRevealNewMessages/);
});

test("opening a conversation with unread messages anchors its latest messages", () => {
  assert.match(chatSource, /const hasUnread = useChatStore\(state => \(state\.unreadByRoleId\[config\.roleId\]/);
  assert.match(chatSource, /restoredScrollScopeRef\.current === conversationDraftKey[\s\S]*?if \(remembered && !remembered\.atBottom && !hasUnread\)[\s\S]*?else \{\s*scrollToBottom\(false\)/);
});

test("fresh history content mounts before the initial bottom anchor runs", () => {
  assert.doesNotMatch(
    chatSource,
    /<AnimatePresence\s+mode="wait">[\s\S]*?<ChatTranscriptSkeleton/,
    "a wait-mode skeleton delays the transcript mount past the isBooting scroll effect",
  );
  assert.match(
    chatSource,
    /showChatSkeleton\s*\?\s*\([\s\S]*?<ChatTranscriptSkeleton[\s\S]*?\)\s*:\s*!config\.remoteReady\s*&&\s*config\.roleId\s*\?/,
    "the skeleton and transcript should swap in the same React commit",
  );
});

test("persisted SSE assistant ids share the visible read-cursor gate", () => {
  assert.match(chatSource, /latestDeliveredHistoryId/);
  assert.match(chatSource, /newlyDelivered/);
  assert.match(chatSource, /shouldTreatAssistantMessageAsNew/);
  assert.match(chatSource, /message\.chapterId \|\| conversationChapterId/);
  assert.match(chatSource, /pendingReadCursorRef\.current = mergePendingReadCursor\(/);
  assert.match(chatSource, /requestAnimationFrame\(\(\) => \{[\s\S]*?scrollToBottom\(false\);[\s\S]*?flushPendingReadCursor\(\)/);
  assert.match(chatSource, /if \(!pageVisible\) \{[\s\S]*?isAtBottomRef\.current = false;[\s\S]*?setIsAtBottom\(false\)/);
});

test("send failure restores input while success clears the exact conversation draft", () => {
  assert.match(chatSource, /const result = await sendMessage/);
  assert.match(chatSource, /if \(result\.ok === false\)/);
  assert.match(chatSource, /setComposerInput\(restoredDraft\)/);
  assert.match(chatSource, /clearConversationDraft\(resolvedDraftKey \|\| draftKeyAtSend\)/);
  assert.match(chatSource, /composerEditRevisionByConversationRef/);
  assert.match(chatSource, /editScopeKeyAtSend/);
  assert.match(chatSource, /editRevisionAtSend/);
  assert.match(chatSource, /hasNewerComposerEdit/);
  assert.match(chatSource, /resolveSubmittedDraftOutcome/);
  assert.match(chatSource, /shouldClearStoredDraft/);
  assert.match(chatSource, /restoredDraft/);
});

test("all send paths capture and pass the visible chapter", () => {
  assert.match(chatSource, /const chapterIdAtSend = conversationChapterId/);
  assert.match(chatSource, /sendMessage\(config\.companionName, roleIdAtSend, actionText, chapterIdAtSend, actionQuote, "action"\)/);
  assert.match(chatSource, /sendMessage\([\s\S]*?config\.companionName,[\s\S]*?roleIdAtSend,[\s\S]*?submittedDraft,[\s\S]*?chapterIdAtSend,[\s\S]*?replyAtSend,[\s\S]*?"text"/);
  assert.match(chatSource, /sendSticker\(config\.companionName, roleIdAtSend, sticker, chapterIdAtSend, replyAtSend\)/);
  assert.match(chatSource, /retryMessage\(roleIdAtSend, message\.id, config\.companionName, chapterIdAtSend\)/);
  assert.match(chatSource, /if \(isCurrentConversation\) requestAnimationFrame\(\(\) => scrollToBottom\(\)\)/);
  assert.match(chatSource, /sendSticker[\s\S]*?const activeScope = activeReadScopeRef\.current[\s\S]*?if \(isCurrentConversation\) requestAnimationFrame/);
});

test("send uses an immediate handler mutex so a double click cannot restore a busy draft", () => {
  assert.match(chatSource, /sendInFlightRef/);
  assert.match(chatSource, /if \(sendInFlightRef\.current/);
  assert.match(chatSource, /sendInFlightRef\.current = true/);
  assert.match(chatSource, /finally \{[\s\S]*?sendInFlightRef\.current = false/);
});

test("fresh history completion is fenced after route cleanup or unmount", () => {
  assert.match(chatSource, /freshHistoryRequestTokenRef/);
  assert.match(chatSource, /let cancelled = false/);
  assert.match(chatSource, /if \(cancelled \|\| freshHistoryRequestTokenRef\.current !== requestToken\) return/);
  assert.match(chatSource, /return \(\) => \{[\s\S]*?cancelled = true/);
});

test("conversation draft migrates when active scope resolves to a persisted chapter", () => {
  assert.match(chatSource, /migrateConversationDraft/);
  assert.match(chatSource, /previousConversationDraftKeyRef/);
});

test("proactive-contact fallback copy is gender neutral", () => {
  assert.match(chatSource, /pendingProactiveFeedback\?\.reason \|\| "只是想和你说说话"/);
  assert.doesNotMatch(chatSource, /她只是想和你说说话/);
});
