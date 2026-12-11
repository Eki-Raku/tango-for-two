import { useCallback, useEffect, useRef, useState } from "react";
import { ChatComposer } from "~/components/chat/ChatComposer";
import { useChatStore } from "~/stores";
import type { ChatPageViewScope } from "./Chat";

export function ChatPageComposer({ scope, focusRequest, canSend }: {
  scope: ChatPageViewScope;
  focusRequest: number;
  canSend: boolean;
}) {
  const { config, conversationDraftKey, activeConversationDraftKey, conversationEditScopeKey,
    composerEditRevisionByConversationRef, migrateConversationDraft, setConversationDraft,
    stopTypingSignals, handleSend, handleSendSticker } = scope;
  const actionDraftKey = conversationDraftKey ? `${conversationDraftKey}:action` : "";
  const storedDraft = useChatStore(state => state.draftByConversationKey[conversationDraftKey]);
  const storedActionDraft = useChatStore(state => (actionDraftKey ? state.draftByConversationKey[actionDraftKey] : ""));
  const [field, setField] = useState({ key: conversationDraftKey, value: storedDraft ?? "" });
  const [actionField, setActionField] = useState({ key: actionDraftKey, value: storedActionDraft ?? "" });
  const inputRef = useRef(field.value);
  const actionInputRef = useRef(actionField.value);
  const previousConversationDraftKeyRef = useRef(conversationDraftKey);
  const setComposerInput = useCallback((value: string) => {
    inputRef.current = value;
    setField((current) => current.key === conversationDraftKey && current.value === value
      ? current : { key: conversationDraftKey, value });
  }, [conversationDraftKey]);
  const setComposerActionInput = useCallback((value: string) => {
    actionInputRef.current = value;
    setActionField((current) => current.key === actionDraftKey && current.value === value
      ? current : { key: actionDraftKey, value });
  }, [actionDraftKey]);

  const syncDraftRef = useRef({
    migrateConversationDraft,
    setComposerInput,
    setComposerActionInput,
  });
  syncDraftRef.current = {
    migrateConversationDraft,
    setComposerInput,
    setComposerActionInput,
  };

  useEffect(() => {
    const previous = previousConversationDraftKeyRef.current;
    previousConversationDraftKeyRef.current = conversationDraftKey;
    if (previous && previous === activeConversationDraftKey && previous !== conversationDraftKey) {
      syncDraftRef.current.migrateConversationDraft(previous, conversationDraftKey);
      if (actionDraftKey) syncDraftRef.current.migrateConversationDraft(`${previous}:action`, actionDraftKey);
    }
    const drafts = useChatStore.getState().draftByConversationKey;
    syncDraftRef.current.setComposerInput(drafts[conversationDraftKey] ?? "");
    syncDraftRef.current.setComposerActionInput(actionDraftKey ? (drafts[actionDraftKey] ?? "") : "");
  }, [activeConversationDraftKey, conversationDraftKey, actionDraftKey, storedDraft, storedActionDraft]);

  const value = field.key === conversationDraftKey ? field.value : storedDraft ?? "";
  const actionValue = actionField.key === actionDraftKey ? actionField.value : storedActionDraft ?? "";
  const bumpEditRevision = () => {
    if (conversationEditScopeKey) {
      const revisions = composerEditRevisionByConversationRef.current;
      revisions[conversationEditScopeKey] = (revisions[conversationEditScopeKey] ?? 0) + 1;
    }
  };
  const updateDraft = (next: string) => {
    bumpEditRevision();
    setComposerInput(next);
    setConversationDraft(conversationDraftKey, next);
    stopTypingSignals.handleDraftChange(next.trim() ? next : actionInputRef.current);
  };
  const updateActionDraft = (next: string) => {
    bumpEditRevision();
    setComposerActionInput(next);
    if (actionDraftKey) setConversationDraft(actionDraftKey, next);
    stopTypingSignals.handleDraftChange(next.trim() ? next : inputRef.current);
  };
  return <ChatComposer
    sceneMode={scope.sceneMode}
    messageType={scope.composerMessageType}
    onMessageTypeChange={scope.setComposerMessageType}
    conversationKey={conversationDraftKey}
    value={value}
    actionValue={actionValue}
    onChange={updateDraft}
    onActionChange={updateActionDraft}
    focusRequest={focusRequest}
    onSend={() => void handleSend(value, setComposerInput, inputRef, actionValue, setComposerActionInput, actionInputRef)}
    onBlur={stopTypingSignals.handleComposerBlur}
    disabled={!canSend || !config.remoteReady || !config.roleId}
    stickerLibraryDisabled={!config.remoteReady || !config.roleId}
    isSending={scope.isSending}
    placeholder="你想说什么..."
    roleId={config.roleId}
    backendPath={config.backendPath}
    onSendSticker={handleSendSticker}
  />;
}
