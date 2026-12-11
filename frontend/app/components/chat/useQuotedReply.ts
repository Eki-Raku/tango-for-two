import { useCallback, useEffect, useState } from "react";
import { useAuthStore } from "~/stores/authStore";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import type { QuotedMessage } from "~/lib/api/chat";

/** 引用草稿按账号会话与对话保存，迟到发送不能清掉后来选择的引用。 */
export function useQuotedReply(conversationKey: string) {
  const session = useAuthStore(selectCurrentAuthSessionId);
  const key = `t2:reply-draft:${session}:${conversationKey}`;
  const [state, setState] = useState<{ key: string; quote?: QuotedMessage }>({ key });
  useEffect(() => {
    try { const raw = JSON.parse(sessionStorage.getItem(key) || "null"); setState({ key, quote: raw?.id > 0 ? raw : undefined }); }
    catch { setState({ key }); }
  }, [key]);
  const select = useCallback((quote?: QuotedMessage) => {
    setState({ key, quote });
    try { if (quote) sessionStorage.setItem(key, JSON.stringify(quote)); else sessionStorage.removeItem(key); } catch { /* 当前页仍可引用。 */ }
  }, [key]);
  const clearSent = useCallback((sent?: QuotedMessage) => {
    if (!sent) return;
    setState(current => {
      if (current.key !== key || current.quote !== sent) return current;
      try { sessionStorage.removeItem(key); } catch { /* 不影响已保存消息。 */ }
      return { key };
    });
  }, [key]);
  return { quote: state.key === key ? state.quote : undefined, select, clearSent };
}
