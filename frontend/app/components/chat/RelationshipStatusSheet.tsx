import { businessNow } from "~/lib/business-clock";
import { ArrowRight, CalendarHeart, Heart, MessageCircleHeart, Sparkles } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SceneLink as Link } from "~/components/transition/SceneCut";
import { useAccess } from "~/features/access/AccessProvider";

import { SheetFooter, SheetHeader } from "~/components/ui/sheet";
import { T2Popover, T2PopoverContent, T2PopoverTrigger, T2PopoverTitle, T2PopoverDescription } from "~/components/ui/t2-popover";
import { T2Button } from "~/components/ui/t2-button";
import { PauseProactiveLifecycleAction } from "~/components/chat/PauseProactiveLifecycleAction";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { proactiveApi, relationshipApi, type RelationshipAggregate } from "~/lib/api";
import { useAuthStore } from "~/stores/authStore";
import { useChatStore } from "~/stores/chatStore";
import { describeRelationshipFeelings, relationshipPreferencesPath } from "./relationshipDisplay";

type RelationshipStatusSheetProps = {
  enabled: boolean;
  roleId: number;
  backendPath?: string;
  roleName: string;
};

import { relationshipStageLabel as stageLabel } from "~/lib/relationship-stage-label";

const TRACK_LABELS: Record<string, string> = {
  companion: "陪伴",
  friendship: "友情",
  romantic: "恋爱",
  familial_child: "亲情",
  familial_parent: "亲情",
  familial_sibling: "亲情",
  mentor: "引导",
  custom: "自定义",
};

export function relationshipStageLabel(stage: string | undefined): string {
  if (!stage) return "阶段未知";
  const label = stageLabel(stage);
  return label === stage ? "阶段未知" : label;
}

function relationshipTrackLabel(track: string | undefined): string {
  if (!track) return "陪伴";
  return TRACK_LABELS[track] || "陪伴";
}

export function daysSinceFirstMet(firstMetAt: number | null): number | null {
  if (!firstMetAt || !Number.isFinite(firstMetAt)) return null;
  const epochMs = firstMetAt > 10_000_000_000 ? firstMetAt : firstMetAt * 1000;
  const days = Math.floor((businessNow() - epochMs) / 86_400_000);
  return days >= 0 ? days : null;
}

export function RelationshipStatusSheet(props: RelationshipStatusSheetProps) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const accountId = useAuthStore(state => state.user?.user_id);
  return <RelationshipStatusScope key={JSON.stringify([accountId, sessionId, props.backendPath, props.roleId, props.enabled])} {...props} />;
}

function RelationshipStatusScope(props: RelationshipStatusSheetProps) {
  const world = useChatStore(state => state.conversationScopeByRoleId[props.roleId]);
  const chapterId = world?.chapterId;
  const lineageId = world?.lineageId;
  const [open, setOpen] = useState(false);
  const previousWorld = useRef({ chapterId, lineageId });
  useLayoutEffect(() => {
    const previous = previousWorld.current;
    // 首次补齐身份保留展开意图；已知世界切换或被清空时立即关闭。
    if ((previous.chapterId != null && previous.chapterId !== chapterId)
      || (previous.lineageId && previous.lineageId !== lineageId)) {
      setOpen(false);
    }
    previousWorld.current = { chapterId, lineageId };
  }, [chapterId, lineageId]);
  // 数据仍严格按世界重建，迟到结果不能进入新世界。
  return <ScopedRelationshipStatusSheet key={JSON.stringify([chapterId, lineageId])}
    {...props} worldReady={Boolean(chapterId && lineageId)} open={open} onOpenChange={setOpen} />;
}

function ScopedRelationshipStatusSheet({
  enabled,
  roleId,
  backendPath,
  roleName,
  worldReady,
  open,
  onOpenChange,
}: RelationshipStatusSheetProps & { worldReady: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const access = useAccess();
  const [aggregate, setAggregate] = useState<RelationshipAggregate | null>(null);
  const [proactiveEnabled, setProactiveEnabled] = useState<boolean | null | undefined>(undefined);
  const [lifecycleStatus, setLifecycleStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const sessionId = useAuthStore(selectCurrentAuthSessionId);

  const refresh = useCallback(() => {
    if (!enabled || !roleId) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void relationshipApi.fetchAggregate(roleId, backendPath)
      .then((result) => {
        if (cancelled) return;
        setAggregate(result);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    if (sessionId) {
      void proactiveApi.fetchPreferences(
        roleId,
        backendPath,
        { expectedSessionId: sessionId },
      )
        .then((result) => {
          if (!cancelled) setProactiveEnabled(result.enabled);
        })
        .catch(() => {
          if (!cancelled) setProactiveEnabled(null);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [backendPath, enabled, roleId, sessionId]);

  useEffect(() => {
    return refresh();
  }, [open, refresh]);

  if (!enabled) return null;

  const stageLabel = aggregate ? relationshipStageLabel(aggregate.stage)
    : failed ? "读取失败" : loading ? "读取中" : "尚未读取";
  const togetherDays = daysSinceFirstMet(aggregate?.first_met_at ?? null);
  const feelings = aggregate ? describeRelationshipFeelings(aggregate) : [];

  return (
    <T2Popover open={open} onOpenChange={onOpenChange}>
      <T2PopoverTrigger asChild>
        <T2Button
          type="button"
          variant="ghost"
          size={null}
          aria-label="打开关系状态"
          aria-busy={loading}
          className="relationship-status-trigger chat-context-entry gap-[var(--chat-entry-gap)] text-[length:var(--chat-entry-font)]"
        >
          <Heart aria-hidden="true" />
          <span className="shrink-0 font-medium">关系</span>
        </T2Button>
      </T2PopoverTrigger>

      <T2PopoverContent
        side="top" aria-label="关系状态" className="chat-context-panel relationship-status-sheet gap-0 overflow-hidden p-0"
      >
        <div className="pointer-events-none absolute inset-x-0 top-0 h-48 bg-[radial-gradient(circle_at_80%_0%,color-mix(in_oklab,var(--primary)_18%,transparent),transparent_68%)]" aria-hidden="true" />
        <SheetHeader className="relative shrink-0 border-b border-border/40 px-6 pb-6 pt-8 text-left">
          <div className="mb-4 flex items-center gap-3 text-primary/72">
            <span className="h-px w-8 bg-primary/45" />
            <span className="font-display text-[10px] tracking-[0.28em] uppercase">你们的关系</span>
          </div>
          <T2PopoverTitle className="font-display text-2xl font-light tracking-[0.08em]">
            {stageLabel}
          </T2PopoverTitle>
          <T2PopoverDescription className="leading-6">
            {aggregate ? `相处方式：${relationshipTrackLabel(aggregate.relationship_track)}` : "读取后展示你们的相处方式。"}
          </T2PopoverDescription>
        </SheetHeader>

        <div
          className="relative min-h-0 flex-1 overflow-y-auto px-6 py-6"
          tabIndex={0}
          aria-label="关系状态详情"
        >
          {aggregate ? (
            <div className="space-y-8">
              {failed ? <p role="status" className="text-sm text-muted-foreground">关系状态刷新失败，仍显示上次读到的资料。</p> : null}
              {feelings.length ? <section aria-labelledby="relationship-status-feelings">
                <div className="mb-3 flex items-center gap-2 text-primary/76">
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  <h3 id="relationship-status-feelings" className="text-[11px] font-medium tracking-[0.16em]">
                    TA 现在
                  </h3>
                </div>
                <dl className="grid gap-2 text-sm">
                  {feelings.map((feeling) => (
                    <div key={feeling.key} className="surface-quiet flex items-center justify-between gap-3 px-3 py-2.5">
                      <dt className="shrink-0 text-xs text-muted-foreground">{feeling.label}</dt>
                      <dd className="min-w-0 text-right font-medium text-foreground">{feeling.text}</dd>
                    </div>
                  ))}
                </dl>
              </section> : null}

              <section aria-labelledby="relationship-status-journey">
                <div className="mb-4 flex items-center gap-2 text-muted-foreground/80">
                  <CalendarHeart className="size-3.5" aria-hidden="true" />
                  <h3 id="relationship-status-journey" className="text-[11px] font-medium tracking-[0.14em] uppercase">
                    相处记录
                  </h3>
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div className="surface-quiet px-3 py-2.5">
                    <p className="text-xs text-muted-foreground">相伴</p>
                    <p className="numeric-tabular mt-0.5 font-medium text-foreground">
                      {togetherDays !== null ? `${togetherDays + 1} 天` : "刚开始"}
                    </p>
                  </div>
                  <div className="surface-quiet px-3 py-2.5">
                    <p className="text-xs text-muted-foreground">说过的话</p>
                    <p className="numeric-tabular mt-0.5 flex items-center gap-1.5 font-medium text-foreground">
                      <MessageCircleHeart className="size-3.5 text-primary/70" aria-hidden="true" />
                      {aggregate.total_messages} 条
                    </p>
                  </div>
                </div>
              </section>
            </div>
          ) : (
            <p role="status" className="surface-quiet px-4 py-8 text-center text-sm text-muted-foreground">
              {failed
                ? "关系状态暂时没有读到，但不会影响你们继续聊天。"
                : loading ? "正在读取你们的关系状态…" : "尚未读取到关系状态，可重新打开面板重试。"}
            </p>
          )}
        </div>

        <SheetFooter className="relative shrink-0 grid grid-cols-1 gap-2 border-t-[1.5px] border-[var(--t2-ink)] bg-[var(--t2-paper)] px-5 py-4">
          {access.can("capabilities.manage") && <PauseProactiveLifecycleAction
            roleId={roleId}
            roleName={roleName}
            backendPath={backendPath}
            enabled={enabled && worldReady}
            proactiveEnabled={proactiveEnabled}
            onCompleted={(result) => {
              setProactiveEnabled(false);
              setLifecycleStatus(result.status_message);
            }}
          />}
          {lifecycleStatus ? (
            <p role="status" className="px-3 text-xs leading-6 text-muted-foreground">{lifecycleStatus}</p>
          ) : null}
          {access.canVisit(relationshipPreferencesPath(roleId)) && <T2Button asChild variant="outline" size="sm" className="justify-between px-3">
            <Link to={relationshipPreferencesPath(roleId)}>
              <span>关系与陪伴设置</span>
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </T2Button>}
        </SheetFooter>
      </T2PopoverContent>
    </T2Popover>
  );
}
