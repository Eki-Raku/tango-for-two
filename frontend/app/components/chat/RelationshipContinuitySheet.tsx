import { T2Disclosure } from "~/components/ui/t2-disclosure";
import { ArrowRight, BookHeart, BookOpenText, NotebookText, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { SceneLink as Link } from "~/components/transition/SceneCut";
import { useAccess } from "~/features/access/AccessProvider";

import { SheetFooter, SheetHeader } from "~/components/ui/sheet";
import { T2Popover, T2PopoverContent, T2PopoverTrigger, T2PopoverTitle, T2PopoverDescription } from "~/components/ui/t2-popover";
import { T2Button } from "~/components/ui/t2-button";
import { cn } from "~/lib/utils";

import {
  continuityPreview,
  continuitySummaryItems,
  continuityMemoryTitle,
  continuityDate,
  diaryRecordHref,
  selectVisibleCognition,
  selectLatestDiary,
  selectRecentMemories,
} from "./relationshipContinuityModel";
import { useRelationshipContinuity } from "./useRelationshipContinuity";

type RelationshipContinuitySheetProps = {
  enabled: boolean;
  accountId: string | number;
  roleId: number;
  backendPath?: string;
  roleName: string;
  displayTimezone?: string;
};

function ContinuitySkeleton() {
  return (
    <div className="space-y-5" aria-label="正在读取记忆与日记">
      <div className="h-20 animate-pulse bg-muted/45" />
      <div className="ml-2 space-y-4 border-l border-primary/15 pl-6">
        <div className="h-16 animate-pulse bg-muted/30" />
        <div className="h-16 animate-pulse bg-muted/30" />
      </div>
    </div>
  );
}

export function RelationshipContinuitySheet({
  enabled,
  accountId,
  roleId,
  backendPath,
  roleName,
  displayTimezone = "Asia/Shanghai",
}: RelationshipContinuitySheetProps) {
  const { canVisit } = useAccess();
  const {
    relationship,
    dashboard,
    loading,
    relationshipFailed,
    dashboardFailed,
    refresh,
    scopeKey,
  } = useRelationshipContinuity({ enabled, accountId, roleId, backendPath });
  const [open, setOpen] = useState(false);
  const relationshipSummary = relationship?.relationship_summary?.text?.trim() || "";
  const summaryItems = continuitySummaryItems(relationshipSummary);
  const recentMemories = dashboard ? selectRecentMemories(dashboard) : [];
  const latestDiary = dashboard ? selectLatestDiary(dashboard) : null;
  const cognitionGroups = selectVisibleCognition(relationship?.relationship_cognition);
  const hasContinuityContent = Boolean(relationshipSummary || cognitionGroups.length || recentMemories.length || latestDiary);
  useEffect(() => { setOpen(false); }, [scopeKey]);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) void refresh();
  };

  return (
    <T2Popover open={open} onOpenChange={handleOpenChange}>
      <T2PopoverTrigger asChild>
        <T2Button
          type="button"
          variant="ghost"
          size={null}
          aria-label="打开记忆与日记"
          className="relationship-continuity-trigger chat-context-entry gap-[var(--chat-entry-gap)] text-[length:var(--chat-entry-font)]"
        >
          <BookHeart aria-hidden="true" />
          <span className="shrink-0 font-medium">记忆与日记</span>
        </T2Button>
      </T2PopoverTrigger>

      <T2PopoverContent
        side="top" aria-label="记忆与日记" className="chat-context-panel relationship-continuity-sheet gap-0 overflow-hidden p-0"
      >
        <SheetHeader className="relative border-b border-border/40 px-6 py-4 text-left">
          <T2PopoverTitle className="text-lg font-semibold">
            记忆与日记
          </T2PopoverTitle>
          <T2PopoverDescription className="leading-6">
            {roleName}与你的相处记录。
          </T2PopoverDescription>
        </SheetHeader>

        <div className="relative min-h-0 flex-1 overflow-y-auto px-6 py-6">
          {loading && !hasContinuityContent ? (
            <ContinuitySkeleton />
          ) : (
            <div className="space-y-8">
              <section aria-labelledby="relationship-continuity-summary">
                <div className="mb-3 flex items-center gap-2 text-primary/76">
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  <h3 id="relationship-continuity-summary" className="text-[11px] font-medium tracking-[0.16em] uppercase">
                    相处近况
                  </h3>
                </div>
                {summaryItems.length > 1 ? <>
                  <ul className="grid list-disc gap-3 pl-5 text-base leading-7 text-foreground/88" aria-label="相处近况条目">
                    {summaryItems.map((item, index) => <li key={index} className="break-words">{item}</li>)}
                  </ul>
                  <T2Disclosure className="mt-3 text-sm" label={"查看近况原文"}>
                    <p className="mt-2 whitespace-pre-wrap break-words leading-7">{relationshipSummary}</p>
                  </T2Disclosure>
                </> : <p className="font-display text-[1.06rem] leading-8 tracking-[0.025em] text-foreground/88">
                  {relationshipSummary || (relationshipFailed
                    ? "关系信息读取失败，可继续聊天。"
                    : "暂无关系摘要。")}
                </p>}
              </section>

              {cognitionGroups.length ? (
                <section aria-labelledby="relationship-cognition-title">
                  <div className="mb-4 flex items-center gap-2 text-primary/76">
                    <BookHeart className="size-3.5" aria-hidden="true" />
                    <h3 id="relationship-cognition-title" className="text-[11px] font-medium tracking-[0.14em] uppercase">
                      对你的了解
                    </h3>
                  </div>
                  <div className="space-y-5">
                    {cognitionGroups.map((group) => (
                      <div key={group.title}>
                        <h4 className="mb-2 text-xs font-medium text-muted-foreground">{group.title}</h4>
                        <ul className="space-y-2">
                          {group.items.map((item) => (
                            <li key={item.id} className="surface-muted px-4 py-3 text-sm leading-6 text-foreground/86">
                              {item.summary}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              <section aria-labelledby="relationship-continuity-memories">
                <div className="mb-4 flex items-center gap-2 text-muted-foreground/80">
                  <BookOpenText className="size-3.5" aria-hidden="true" />
                  <h3 id="relationship-continuity-memories" className="text-[11px] font-medium tracking-[0.14em] uppercase">
                    最近记忆
                  </h3>
                </div>
                {recentMemories.length ? (
                  <div className="relative ml-1 border-l border-primary/18 pl-6">
                    {recentMemories.map((memory, index) => (
                      <article className={cn("relative", index > 0 && "mt-6")} key={`${memory.memory_type}-${memory.id}`}>
                        <span className="absolute -left-[1.78rem] top-1.5 size-2 rotate-45 border border-[var(--t2-ink)] bg-[var(--t2-paper)]" aria-hidden="true" />
                        <div className="mb-1.5 flex items-center gap-2 text-[10px] tracking-[0.08em] text-muted-foreground/62">
                          <span>{memory.memory_type === "long_term" ? "长期记忆" : "近期记忆"}</span>
                          <span aria-hidden="true">·</span>
                          <time>更新于 {continuityDate(memory, displayTimezone)}</time>
                        </div>
                        <h4 className="line-clamp-2 break-words text-sm font-medium leading-6 text-foreground/88">
                          {continuityMemoryTitle(memory)}
                        </h4>
                        <p className="mt-1 text-sm leading-6 text-muted-foreground/82">
                          {continuityPreview(memory) || "这条记忆没有正文。"}
                        </p>
                        <T2Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="mt-2 h-7 px-2 text-[11px] text-primary/82"
                          asChild
                        >
                          <Link to={`/memory?role_id=${roleId}&memory_id=${memory.id}`}>查看来源与管理</Link>
                        </T2Button>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm leading-6 text-muted-foreground/72">
                    {dashboardFailed ? "最近记忆暂时没有读到。" : "暂无记忆。"}
                  </p>
                )}
              </section>

              <section aria-labelledby="relationship-continuity-diary">
                <div className="mb-4 flex items-center gap-2 text-muted-foreground/80">
                  <NotebookText className="size-3.5" aria-hidden="true" />
                  <h3 id="relationship-continuity-diary" className="text-[11px] font-medium tracking-[0.14em] uppercase">
                    最近的日记
                  </h3>
                </div>
                {latestDiary ? (
                  <article className="border border-[var(--t2-line)] bg-[var(--t2-panel)] px-4 py-3">
                    <div className="mb-1 text-[10px] tracking-[0.08em] text-muted-foreground/62">
                      <time>更新于 {continuityDate(latestDiary, displayTimezone)}</time>
                    </div>
                    <h4 className="text-sm font-medium leading-6 text-foreground/88">
                      {canVisit("/diary") ? <Link to={diaryRecordHref(latestDiary)} className="underline underline-offset-4">{latestDiary.title?.trim() || "日记"}</Link> : latestDiary.title?.trim() || "日记"}
                    </h4>
                    <p className="mt-1 text-sm leading-6 text-muted-foreground/82">
                      {continuityPreview(latestDiary, 180) || "这篇日记没有正文。"}
                    </p>
                  </article>
                ) : (
                  <p className="text-sm leading-6 text-muted-foreground/72">
                    {dashboardFailed ? "最近日记暂时没有读到。" : "夜晚整理后，日记会出现在这里。"}
                  </p>
                )}
              </section>

              {relationshipFailed && dashboardFailed && !hasContinuityContent ? (
                <p className=" border border-border/45 bg-muted/16 px-3 py-2.5 text-xs leading-5 text-muted-foreground/72">
                  暂时没能读到完整脉络，稍后再次打开即可重试。
                </p>
              ) : null}
            </div>
          )}
        </div>

        <SheetFooter className="relative grid grid-cols-2 gap-2 border-t-[1.5px] border-[var(--t2-ink)] bg-[var(--t2-paper)] px-5 py-4">
          <T2Button asChild variant="outline" size="sm" className="justify-between px-3">
            <Link to="/memory">
              <span>全部记忆</span>
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </T2Button>
          {canVisit("/diary") && <T2Button asChild variant="ghost" size="sm" className="justify-between px-3">
            <Link to="/diary">
              <span>查看日记</span>
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </T2Button>}
        </SheetFooter>
      </T2PopoverContent>
    </T2Popover>
  );
}
