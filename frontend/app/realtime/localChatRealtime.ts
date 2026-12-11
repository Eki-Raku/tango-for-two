import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { localChatCall, localChatEventFrame, type LocalChatEvent, type LocalChatFeedCursor } from "~/lib/api/local-chat";
import { LocalGameSessionChangedError, readLocalGameStatus, type NativeIdentity } from "~/lib/api/transport";
import { normalizeBackendScope } from "~/lib/runtime-config-core";
import { subscribeVisibleResume } from "~/lib/visible-resume";
import type { RawSseEvent } from "~/sse/eventTypes";

type LocalRealtimeOptions = {
  backendPath: string;
  accountId: string;
  sessionId: string;
  onEvent: (event: RawSseEvent) => void;
  onOpen: () => void;
  onReconnecting: () => void;
  onSharedMessagesChanged: () => void;
  onSharedRolesChanged?: () => void;
  onSharedContentChanged?: (roleId: number) => void;
  onSharedContact?: (contact: SharedContact) => void;
};

type SharedContact = { roleId: number; chapterId: number; lineageId: string; historyId: number; body: string; expiresAt: number };
type SharedGameChange = { generation: number; rolesChanged: boolean; messagesChanged: boolean; contentRoles?: number[]; contacts?: SharedContact[] };
type LocalChatFeed = Record<keyof LocalChatFeedCursor, LocalChatEvent[]> & { sharedPosition: number | null };
const SHARED_POSITION_CHECK_MS = 5_000;

/** Native signals carry no message bodies. Read only committed records after the two cursors. */
export function connectLocalChatRealtime(options: LocalRealtimeOptions): { close: () => void } {
  const { accountId, backendPath, sessionId } = options;
  const controller = new AbortController();
  const signal = controller.signal;
  let pinned: NativeIdentity | undefined;
  let cursor: LocalChatFeedCursor | undefined;
  let unlisten: UnlistenFn | undefined;
  let unlistenShared: UnlistenFn | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1000;
  let pending = true;
  let reading = false;
  let opened = false;
  let sharedPosition: number | null = null;
  let sharedMessagesChanged = false;

  const drain = async () => {
    if (reading || !pending || signal.aborted || retryTimer !== undefined) return;
    reading = true;
    try {
      if (!unlisten) {
        const stopListening = await listen<number>("t2-local-chat-updated", event => {
          if (!pinned || event.payload === pinned.generation) wake();
        });
        if (signal.aborted) { stopListening(); return; }
        unlisten = stopListening;
      }
      if (!unlistenShared) {
        const stopShared = await listen<SharedGameChange>("t2-shared-game-updated", ({ payload }) => {
          if (!pinned || pinned.generation !== payload.generation || signal.aborted) return;
          if (payload.rolesChanged) options.onSharedRolesChanged?.();
          if (payload.messagesChanged) {
            sharedMessagesChanged = true;
            wake();
          }
          for (const roleId of payload.contentRoles ?? []) options.onSharedContentChanged?.(roleId);
          for (const contact of payload.contacts ?? []) options.onSharedContact?.(contact);
        });
        if (signal.aborted) { stopShared(); return; }
        unlistenShared = stopShared;
      }
      if (!pinned) {
        const { identity, readReady } = await readLocalGameStatus();
        signal.throwIfAborted();
        if (!identity || !readReady) throw new Error("本机对话尚未就绪");
        if (identity.backendScope !== normalizeBackendScope(backendPath)
          || identity.accountId !== accountId || identity.sessionId !== sessionId) throw new LocalGameSessionChangedError();
        pinned = identity;
        options.onSharedRolesChanged?.();
      }
      if (!cursor) cursor = await localChatCall<LocalChatFeedCursor>({ events: { tail: true } }, backendPath, sessionId, signal, pinned);
      do {
        pending = false;
        const batch = await localChatCall<LocalChatFeed>({ events: { feed: cursor } },
          backendPath, sessionId, signal, pinned);
        signal.throwIfAborted();
        if (typeof batch.sharedPosition === "number" && (sharedPosition === null || batch.sharedPosition > sharedPosition)) {
          sharedPosition = batch.sharedPosition;
          sharedMessagesChanged = true;
        }
        for (const kind of ["chat", "proactive"] as const) {
          pending ||= batch[kind].length === 100;
          for (const event of batch[kind]) {
            if (event.event_id <= cursor[kind]) continue;
            cursor[kind] = event.event_id;
            const frame = localChatEventFrame(event, accountId);
            if (frame) options.onEvent(frame);
          }
        }
      } while (pending && !signal.aborted);
      if (!signal.aborted) {
        const changed = sharedMessagesChanged;
        sharedMessagesChanged = false;
        if (!opened) { opened = true; options.onOpen(); }
        else if (changed) options.onSharedMessagesChanged();
      }
      retryDelay = 1000;
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof LocalGameSessionChangedError) { close(); return; }
      if (opened) options.onReconnecting();
      opened = false;
      pending = true;
      if (document.visibilityState !== "hidden") {
        retryTimer = setTimeout(() => { retryTimer = undefined; void drain(); }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    } finally {
      reading = false;
    }
  };
  const wake = () => { pending = true; void drain(); };
  const resume = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    retryDelay = 1000;
    wake();
  };
  const unsubscribeResume = subscribeVisibleResume(resume);
  // The worker commits independently of the WebView. Check its durable
  // position even when a foreground Tauri notification never arrives.
  const positionTimer = setInterval(() => {
    if (document.visibilityState === "visible") wake();
  }, SHARED_POSITION_CHECK_MS);
  const close = () => {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(retryTimer);
    clearInterval(positionTimer);
    unsubscribeResume();
    unlisten?.();
    unlistenShared?.();
  };
  wake();
  return { close };
}
