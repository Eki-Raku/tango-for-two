import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { chatApi } from "~/lib/api/chat";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { useChatStore } from "~/stores/chatStore";
import { mapHistoryToMessages } from "~/stores/chat/historyMapping";
import type { Message } from "~/stores/chat/chatStoreTypes";
import { captureConversationView, conversationViewIsCurrent } from "~/stores/chat/realtimeScopes";
import { focusChatMessage } from "./locateChatMessage";
import { useChatSearchMode } from "./chatSearchMode";

/** 搜索只替换当前视窗，不把不连续历史写进实时消息缓存。 */
export function useChatSearchWindow(roleId: number, backendPath: string | undefined,
  scroller: RefObject<HTMLDivElement | null>, reducedMotion: boolean) {
  const active = useChatSearchMode(state => state.active);
  const sessionId = useAuthStore(selectCurrentAuthSessionId) ?? "";
  const world = useChatStore(state => state.conversationScopeByRoleId[roleId]);
  const scopeKey = JSON.stringify([sessionId, backendPath, roleId, world?.chapterId, world?.lineageId]);
  const [windowState, setWindowState] = useState<{ scope: string; messages: Message[]; older: boolean; newer: boolean } | null>(null);
  const control = useRef<AbortController | null>(null);
  const [loadingDirection, setLoadingDirection] = useState<"older" | "newer" | null>(null);
  const locating = useRef<number | null>(null);
  const paging = useRef<number | null>(null);
  const generation = useRef(0);
  const originalTop = useRef<number | null>(null);
  const wasActive = useRef(false);
  const cancel = useCallback(() => {
    generation.current += 1; control.current?.abort(); paging.current = null; locating.current = null; setLoadingDirection(null);
  }, []);
  // 在搜索顶栏和消息视窗改变布局前保存原位，避免把布局后的滚动锚定当成原位。
  useLayoutEffect(() => useChatSearchMode.subscribe((state, previous) => {
    if (state.active && !previous.active) originalTop.current = scroller.current?.scrollTop ?? 0;
  }), [scroller]);
  useLayoutEffect(() => {
    if (!active && wasActive.current) {
      cancel(); setWindowState(null);
      if (scroller.current && originalTop.current !== null) scroller.current.scrollTop = originalTop.current;
      document.getElementById("chat-history-entry")?.focus({ preventScroll: true });
    }
    wasActive.current = active;
  }, [active, cancel, scroller]);
  useEffect(() => () => { cancel(); useChatSearchMode.getState().close(); }, [scopeKey, cancel]);
  const locate = useCallback(async (id: number) => {
    cancel();
    const ticket = generation.current;
    locating.current = ticket;
    const controller = new AbortController(); control.current = controller;
    const view = captureConversationView(useChatStore.getState(), roleId);
    const current = () => ticket === generation.current && !controller.signal.aborted
      && useChatSearchMode.getState().active && conversationViewIsCurrent(useChatStore.getState(), view);
    const find = () => scroller.current?.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
    try {
      if (!find()) {
        const rows = await chatApi.historyAround(roleId, id, backendPath, { expectedSessionId: sessionId, signal: controller.signal }, view.chapterId ?? undefined);
        if (!current()) return;
        const index = rows.findIndex(row => Number(row.id) === id);
        if (index < 0) throw new Error("无法定位这条记录");
        setWindowState({ scope: scopeKey, messages: mapHistoryToMessages(rows),
          older: index === 20, newer: rows.length - index - 1 === 20 });
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }
      if (!current()) return;
      if (!focusChatMessage(id, scroller.current, reducedMotion)) throw new Error("无法定位这条记录");
    } catch (reason) { if (current()) throw reason; }
    finally { if (locating.current === ticket) locating.current = null; }
  }, [backendPath, cancel, reducedMotion, roleId, scopeKey, scroller, sessionId]);
  const window = active && windowState?.scope === scopeKey ? windowState : null;
  const load = async (direction: "older" | "newer") => {
    if (!window?.[direction] || (paging.current !== null || locating.current !== null)) return;
    const edge = Number((direction === "older" ? window.messages[0] : window.messages.at(-1))?.id);
    if (!edge) return;
    const controller = new AbortController();
    control.current = controller;
    const ticket = generation.current;
    const view = captureConversationView(useChatStore.getState(), roleId);
    const current = () => ticket === generation.current && !controller.signal.aborted
      && useChatSearchMode.getState().active && conversationViewIsCurrent(useChatStore.getState(), view);
    paging.current = ticket;
    setLoadingDirection(direction);
    try {
      const rows = await chatApi.fetchHistory(roleId, direction === "older" ? edge : undefined,
        backendPath, view.chapterId ?? undefined, direction === "newer" ? edge : undefined, 20,
        { expectedSessionId: sessionId, signal: controller.signal });
      if (!current()) return;
      const anchor = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${edge}"]`);
      const top = anchor?.getBoundingClientRect().top;
      const ids = new Set(window.messages.map(message => message.id));
      const added = mapHistoryToMessages(rows).filter(message => !ids.has(message.id));
      setWindowState({ ...window, [direction]: added.length === 20,
        messages: direction === "older" ? [...added, ...window.messages] : [...window.messages, ...added] });
      if (direction === "older" && top !== undefined) {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        if (current() && anchor?.isConnected && scroller.current) {
          scroller.current.scrollTop += anchor.getBoundingClientRect().top - top;
        }
      }
    } catch (reason) {
      if (current()) throw reason;
    } finally {
      if (paging.current === ticket) {
        paging.current = null;
        setLoadingDirection(null);
      }
    }
  };
  return { messages: window?.messages ?? null, older: window?.older, newer: window?.newer,
    loadingDirection, locate, load, cancel, scopeKey };
}
