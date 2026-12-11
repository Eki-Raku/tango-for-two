import { readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

function sourcePaths(entryPath) {
  const path = normalize(entryPath instanceof URL ? fileURLToPath(entryPath) : entryPath);
  const directory = dirname(path);
  const families = {
    "MainLayout.tsx": ["MainLayout.tsx", "ChatRoleNotch.tsx"],
    "Chat.tsx": ["Chat.tsx", "ChatView.tsx", "ChatPageComposer.tsx", "ChatTranscriptRow.tsx", "ChatWelcome.tsx", "ChatActivitySheet.tsx", "useChatPresentation.ts", "useChatRoleContext.ts", "useChatReadCursor.ts", "useChatReplyRecovery.ts", "useChatFailedMessageRecovery.ts", "useChatStopTypingSignals.ts", "chatTypingSignalThrottle.ts", "chatScrollMemory.ts"],
    "ChatView.tsx": ["ChatView.tsx", "ChatPageComposer.tsx", "ChatTranscriptRow.tsx"],
    "OpeningEnvelope.tsx": ["OpeningEnvelope.tsx", "UnifiedAuthForm.tsx", "useUnifiedAuthFlow.ts"],
    "MemoryGraphCanvas.tsx": [
      "MemoryGraphCanvas.tsx",
      "MemoryGraphCanvasView.tsx",
      "MemoryNodePreview.tsx",
      "MemoryDetailSheet.tsx",
      "MemoryGraphSearch.tsx",
      "MemoryProvenancePanel.tsx",
      "memoryGraphCanvasShared.ts",
      "useMemoryGraphCanvasController.ts",
      "useMemoryGraphGestures.ts",
      "useMemoryGraphPreview.ts",
      "memoryGraphPreviewPosition.ts",
      "memoryGraphViewport.ts",
    ],
    "Diary.tsx": ["Diary.tsx", "DiaryReadingView.tsx"],
    "RoleEdit.tsx": ["RoleEdit.tsx", "RoleEditView.tsx", "roleEditDomain.ts", "roleEditAvatarController.ts", "RoleEditMediaSettings.tsx", "RoleEditDeveloperPanel.tsx"],
    "Settings.tsx": [
      "Settings.tsx",
      "PersonalSettingsPanels.tsx",
      "useAppearanceSettings.ts",
    ],
    "Profile.tsx": ["Profile.tsx", "ProfileSessionsSection.tsx", "ProfileContactRow.tsx", "ProfileContactDialog.tsx"],
    "WorkshopShell.tsx": ["WorkshopShell.tsx", "hooks/useWorkshopTaskOutcome.ts", "hooks/useWorkshopRestoration.ts", "workshopProfileActions.ts"],
    "auth-session.ts": ["auth-session.ts", "auth-session-refresh.ts"],
    "authStore.ts": ["authStore.ts", "authStoreEvents.ts", "authStoreDomain.ts"],
    "chatStore.ts": [
      "chatStore.ts",
      "chat/chatStoreEventActions.ts",
      "chat/chatStoreScopeActions.ts",
      "chat/chatStoreRealtimeActions.ts",
      "chat/chatStoreRetryActions.ts",
      "chat/chatStoreRuntime.ts",
      "chat/chatStoreSendActions.ts",
      "chat/chatStoreSession.ts",
      "chat/chatStoreTypes.ts",
    ],
    "core-journey.mjs": [
      "core-journey.mjs",
      "core-journey-chat.mjs",
      "core-journey-domain.mjs",
      "core-journey-domain-flows.mjs",
      "core-journey-helpers.mjs",
    ],
    "roleStore.ts": [
      "roleStore.ts",
      "role/roleAffectMetadata.ts",
      "role/roleStoreLifecycleActions.ts",
      "role/roleStoreVisualActions.ts",
    ],
    "role.ts": ["role.ts", "role.types.ts"],
  };
  return (families[basename(path)] || [basename(path)]).map((name) => join(directory, name));
}

export function readSourceFamily(entryPath) {
  return sourcePaths(entryPath)
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
}
