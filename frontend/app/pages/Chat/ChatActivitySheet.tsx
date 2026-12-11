import "~/pages/Chat/ChatLifeActivitySummary.css";
import { ChevronRight, Clock3, ArrowRight, Search } from "lucide-react";
import { useState } from "react";
import { SceneLink as Link } from "~/components/transition/SceneCut";
import type { CompanionLifeSnapshot } from "~/lib/api";
import { SheetHeader } from "~/components/ui/sheet";
import { T2Popover, T2PopoverContent, T2PopoverTrigger, T2PopoverTitle, T2PopoverDescription } from "~/components/ui/t2-popover";
import { T2Button } from "~/components/ui/t2-button";
import { ChatLifeActivitySummary } from "./ChatLifeActivitySummary";
import { chatActivityIndicator } from "~/components/layout/roleStatusLabel";
import { useAccess } from "~/features/access/AccessProvider";
import { useChatSearchMode } from "~/components/chat/chatSearchMode";

/** 聊天旁的只读近况；保留过期与失败标识，完整日程沿原页面查看。 */
export function ChatActivitySheet({ snapshot, status, roleId, roleName, isTyping = false, backendPath, displayTimezone }: {
  snapshot: CompanionLifeSnapshot | null;
  status: string;
  roleId: number; roleName: string;
  isTyping?: boolean;
  backendPath?: string; displayTimezone?: string;
}) {
  const access = useAccess();
  const [open, setOpen] = useState(false);
  const openSearch = useChatSearchMode(state => state.open);
  const indicator = chatActivityIndicator({ snapshot, status, roleId, isTyping });
  return <><T2Popover open={open} onOpenChange={setOpen}>
    <T2PopoverTrigger asChild><T2Button variant="ghost" size={null} className="chat-role-activity shrink min-w-0 flex-col items-start gap-0.5 md:flex-row md:items-center md:gap-2.5"
      data-activity-kind={indicator.kind} aria-label={`${roleName}，${indicator.label}，查看近况与日程`}>
      <span className="chat-role-notch-name" title={roleName}>{roleName}</span>
      <span className="chat-role-activity-status">
      <span className="chat-role-activity-light" aria-hidden="true" />
      <span role="status" aria-live="polite" aria-atomic="true">{indicator.label}</span>
      <ChevronRight className="chat-role-activity-chevron size-3.5" aria-hidden="true" />
      </span>
    </T2Button></T2PopoverTrigger>
    <T2PopoverContent side="bottom" align="start" aria-label="近况与日程" className="chat-context-panel">
      <SheetHeader><T2PopoverTitle>近况与日程</T2PopoverTitle><T2PopoverDescription className="chat-role-full-name">{roleName}</T2PopoverDescription></SheetHeader>
      <div className="chat-context-body">
          {snapshot && snapshot.role_id === roleId ? (
            <aside className="life-overview" aria-label={`${roleName}最近的生活状态`}>
              <div className="life-current">
                <header><Clock3 aria-hidden="true" /><span>{status === "current" ? "当前安排" : "上次读取的安排"}</span>
                  <strong>{indicator.label}</strong></header>
                <p>{snapshot.current_activity || "暂无可确认的安排"}</p>
              </div>
              <div className="life-snapshot-time" role={status === "current" ? undefined : "status"}>
                {status !== "current" ? <span>{status === "updating" ? "更新中 · 显示上次近况" : "当前状态待确认 · 显示上次近况"}</span> : null}
                <time dateTime={snapshot.role_local_time} title={`角色当地时间 ${snapshot.role_local_time}`}>
                  读取于 {snapshot.role_local_time.slice(5, 16).replace("T", " ")}
                </time>
              </div>
              {snapshot.life_planning_budget_paused && !snapshot.life_activity ? <p className="life-unavailable" role="status">
                {status === "current" ? "账号额度不足，新的生活安排暂缓。" : "上次读取时，新的生活安排因账号额度不足暂缓。"}
              </p> : null}
              {snapshot.life_activity ? <ChatLifeActivitySummary activity={snapshot.life_activity} isCurrent={status === "current"} /> : null}
            </aside>
          ) : roleId ? (
            <aside className="chat-life-summary border border-[var(--t2-line)] bg-[var(--t2-panel)] px-4 py-3 text-xs text-muted-foreground" role="status" aria-label={`${roleName}最近的生活状态`}>
              {status === "updating" ? "正在更新近况…" : "暂时无法获取近况。"}
            </aside>
          ) : null}


      </div>
      <div className="chat-context-footer grid gap-2">
        {access.canVisit("/schedule") && <T2Button asChild variant="outline" className="min-h-11 w-full">
          <Link to="/schedule" onClick={() => setOpen(false)}>查看完整日程<ArrowRight className="size-4" aria-hidden="true" /></Link>
        </T2Button>}
        {roleId > 0 && access.canVisit(`/roles/${roleId}/edit`) && <T2Button asChild variant="outline" className="min-h-11 w-full">
          <Link to={`/roles/${roleId}/edit`} onClick={() => setOpen(false)}>角色资料与肖像<ArrowRight className="size-4" aria-hidden="true" /></Link>
        </T2Button>}
        {access.can("chat.view") && <T2Button variant="ghost" className="min-h-11 w-full" onClick={() => { setOpen(false); openSearch(); }}>
          <Search className="size-4" aria-hidden="true" />查找聊天记录
        </T2Button>}
      </div>
    </T2PopoverContent>
  </T2Popover>
  </>;
}
