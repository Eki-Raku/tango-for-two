import { Reply, X } from "lucide-react";
import type { QuotedMessage } from "~/lib/api/chat";
import { T2Button } from "~/components/ui/t2-button";

/** 引用是气泡旁的小挂件，原文只作单行摘要，点击定位原消息。 */
export function ChatQuotePreview({ quote, roleName, onJump, onRemove, tabIndex }: {
  quote: QuotedMessage; roleName: string; onJump: (id: number) => void; onRemove?: () => void; tabIndex?: number;
}) {
  const speaker = quote.role === "user" ? "你" : roleName;
  const summary = `${speaker}：${quote.has_image ? "[图片] " : ""}${quote.message || "图片消息"}`;
  const locatableId = quote.id != null && Number.isFinite(quote.id) && quote.id > 0 ? quote.id : null;
  return <div className="chat-quote-preview" data-message-type={quote.message_type || "text"} data-draft={onRemove ? "true" : undefined}>
    <T2Button type="button" variant="ghost" size={null} className="chat-quote-link justify-start" data-chat-row-action tabIndex={tabIndex} disabled={locatableId === null} onClick={() => { if (locatableId !== null) onJump(locatableId); }} aria-label={locatableId !== null ? `查看引用原消息：${speaker}${quote.message_type === "action" ? "的动作" : ""}` : `引用原消息（暂不可定位）：${speaker}`} title={summary}>
      <Reply className="size-4 shrink-0" aria-hidden="true" /><span>{summary}</span>
    </T2Button>
    {onRemove && <T2Button size="icon" variant="ghost" className="size-11 shrink-0" aria-label="取消引用" onClick={onRemove}><X className="size-4" aria-hidden="true" /></T2Button>}
  </div>;
}
