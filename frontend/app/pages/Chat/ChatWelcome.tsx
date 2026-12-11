import { useEffect } from "react";
import { SceneLink as Link } from "~/components/transition/SceneCut";
import { ArrowRight, UsersRound } from "lucide-react";
import { useRoleStore } from "~/stores";
import { T2Button } from "~/components/ui/t2-button";
import { useAccess } from "~/features/access/AccessProvider";
import { localGameReadsEnabled } from "~/lib/api/transport";

/** No conversation exists until the user chooses a companion. */
export function ChatWelcome() {
  const access = useAccess();
  const roles = useRoleStore(state => state.roles);
  const loaded = useRoleStore(state => state.loadedRoleList);
  const error = useRoleStore(state => state.error);
  const loadRoles = useRoleStore(state => state.loadRoles);
  useEffect(() => { void loadRoles(); }, [loadRoles]);

  const hasRoles = roles.length > 0;
  const nativeRosterFallback = localGameReadsEnabled() && !access.canVisit("/workshop");
  const destination = hasRoles || nativeRosterFallback ? "/roles" : "/workshop";
  const primaryActionLabel = hasRoles ? "切换角色" : nativeRosterFallback ? "管理角色" : "创建角色";
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-10" aria-live="polite">
      <div className="relative w-full max-w-[440px] rounded-[var(--t2-radius-card,4px)] border border-[var(--t2-line)] bg-[var(--t2-panel)] p-6 text-left shadow-[var(--t2-shadow)]">
        <div className="mb-5 flex items-center justify-between border-b border-[var(--t2-line)] pb-3">
          <span className="text-xs font-medium tracking-[0.02em] text-[var(--t2-ink-3)]">
            聊天
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--t2-border-accent)] bg-[var(--t2-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--t2-accent)]">
            {hasRoles ? `已有 ${roles.length} 位角色` : "暂无角色"}
          </span>
        </div>

        <div className="flex items-start gap-4">
          <div
            className="grid size-11 shrink-0 place-items-center rounded-[var(--t2-radius-control,4px)] border border-[var(--t2-line-strong)] bg-[var(--t2-surface-soft)] text-[var(--t2-ink-2)]"
            aria-hidden="true"
          >
            <UsersRound className="size-5" strokeWidth={1.5} />
          </div>
          <div className="min-w-0 flex-1">
            {error ? (
              <>
                <h1 className="text-base font-semibold tracking-[-0.01em] text-[var(--t2-ink)]">暂时无法读取角色</h1>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--t2-ink-2)]">
                  暂时无法读取角色列表，请重新加载或稍后再试。
                </p>
              </>
            ) : !loaded ? (
              <>
                <h1 className="text-base font-semibold tracking-[-0.01em] text-[var(--t2-ink)]">还没有角色</h1>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--t2-ink-2)]" role="status">
                  正在读取角色…
                </p>
              </>
            ) : (
              <>
                <h1 className="text-base font-semibold tracking-[-0.01em] text-[var(--t2-ink)]">{hasRoles ? "尚未选择角色" : "还没有角色"}</h1>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--t2-ink-2)]">
                  {hasRoles ? "还没有选定当前对话角色，先去挑一位要继续相处的角色。" : nativeRosterFallback ? "还没有角色，可到角色页查看创建入口。" : "还没有角色，先去工坊创建第一位角色。"}
                </p>
              </>
            )}
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--t2-line)] pt-4">
          {error ? (
            <T2Button variant="outline" size="sm" onClick={() => void loadRoles()}>重新加载</T2Button>
          ) : (nativeRosterFallback || access.canVisit(destination)) ? (
            <T2Button asChild variant="game" size="sm">
              <Link to={destination} state={{ returnTo: "/chat" }}>
                {primaryActionLabel}<ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </T2Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
