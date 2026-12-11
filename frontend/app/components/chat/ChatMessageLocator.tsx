import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { useChatStore } from "~/stores/chatStore";

/** 只消费当前账号和对话发出的定位动作；等待主聊天完成首次加载后复用历史补载。 */
export function ChatMessageLocator({ roleId, backendPath, ready, onLocate }: {
  roleId: number; backendPath?: string; ready: boolean; onLocate: (id: number) => Promise<void>;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const accountId = useAuthStore(state => state.user?.user_id);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const world = useChatStore(state => state.conversationScopeByRoleId[roleId]);
  const consumed = useRef("");
  const locateRef = useRef(onLocate);
  locateRef.current = onLocate;
  useEffect(() => {
    const target = location.state?.historyLocation;
    if (!ready || !target || consumed.current === location.key) return;
    if (!Number.isSafeInteger(target.messageId) || target.messageId <= 0
      || target.roleId !== roleId || target.accountId !== accountId || target.sessionId !== sessionId
      || target.backendPath !== backendPath
      || target.chapterId != null && target.chapterId !== world?.chapterId
      || target.lineageId != null && target.lineageId !== world?.lineageId) return;
    // 抽屉交回焦点后再定位，避免关闭抽屉时把焦点带回入口。
    const frame = requestAnimationFrame(() => {
      consumed.current = location.key;
      void locateRef.current(target.messageId);
      void navigate(location.pathname + location.search, { replace: true, state: { ...location.state, historyLocation: undefined } });
    });
    return () => cancelAnimationFrame(frame);
  }, [accountId, backendPath, location, navigate, ready, roleId, sessionId, world]);
  return null;
}
