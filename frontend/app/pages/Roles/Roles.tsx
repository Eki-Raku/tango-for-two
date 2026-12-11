import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { useAuthStore } from "~/stores/authStore";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { useSceneNavigate } from "~/components/transition/SceneCut";
import { ArrowLeft, ArrowRight, BookOpen, Check, Loader2, Plus, RotateCcw, Trash2, UserRound } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useLocation } from "react-router";
import { useAccess } from "~/features/access/AccessProvider";
import { SceneReady } from "~/components/transition/SceneCut";
import { RoleGridSkeleton } from "~/components/loading/T2PageSkeletons";
import { useDelayedBusy } from "~/components/loading/useDelayedBusy";
import { RoleAvatarMedia } from "~/components/role/RoleAvatarMedia";
import { RoleCardImport } from "~/components/role/RoleCardImport";
import { invalidateImportedRole } from "~/stores/roleStore";
import { T2Button } from "~/components/ui/t2-button";
import { T2Toast } from "~/components/ui/t2-toast";
import { RoleDeleteDialog } from "./RoleDeleteDialog";
import { useAppConfig } from "~/hooks/useAppConfig";
import { useWorkflowMotion } from "~/features/motion/useWorkflowMotion";
import { collectUnhandledTerminalAvatarTasks, isAvatarTaskActive, useAvatarGenerationTasks } from "~/hooks/useAvatarGenerationTasks";
import { useRoleStore, selectRoles, selectRoleLoading, selectRoleRefreshing, useChatStore } from "~/stores";
import { avatarTaskFailureNotice } from "~/lib/avatar-task-errors";
import { getUpdatedAtTimestamp } from "../RoleEdit/roleEditDomain";

export function getRoleCardAccessibilityState(roleName: string, isFlipped: boolean) {
  return {
    front: {
      ariaLabel: `查看${roleName}的角色操作`,
      ariaHidden: isFlipped,
      inert: isFlipped,
      tabIndex: isFlipped ? -1 : 0,
    },
    back: {
      ariaLabel: `${roleName}的角色操作`,
      ariaHidden: !isFlipped,
      inert: !isFlipped,
    },
  };
}

export function getRoleCardFocusTarget(
  previousActiveCardId: number | null,
  activeCardId: number | null,
): { roleId: number; face: "front" | "back" } | null {
  if (activeCardId !== null) return { roleId: activeCardId, face: "back" };
  if (previousActiveCardId !== null) return { roleId: previousActiveCardId, face: "front" };
  return null;
}

export default function RolesPage() {
  const { can, canVisit } = useAccess();
  const runtime = useAppConfig();
  const sharedGallery = localGameReadsEnabled();
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const reducedMotion = useReducedMotion();
  const unreadByRoleId = useChatStore((state) => state.unreadByRoleId);
  const navigate = useSceneNavigate();
  const location = useLocation();
  const highlightId = (location.state as { highlightId?: number } | null)?.highlightId ?? null;
  const justCreatedName = (location.state as { justCreatedName?: string } | null)?.justCreatedName ?? null;
  const avatarTaskStarted = (location.state as { avatarTaskStarted?: boolean } | null)?.avatarTaskStarted ?? false;
  const unconfirmed = (location.state as { avatarStartUnconfirmed?: boolean } | null)?.avatarStartUnconfirmed === true;
  const [toastMsg, setToastMsg] = useState(() => {
    if (!justCreatedName) return "";
    return avatarTaskStarted
      ? `${justCreatedName} 已创建 · 画像后台生成中`
       : unconfirmed ? `${justCreatedName} 已创建 · 画像任务确认中` : `${justCreatedName} 已创建`;
  });
  // toastMsg 除创建成功外都来自失败分支，用这个标记决定提示条语气。
  const [toastIsError, setToastIsError] = useState(false);
  const [activeCardId, setActiveCardId] = useState<number | null>(null);
  const [importedRoleId, setImportedRoleId] = useState<number | null>(null);
  const [pendingDeleteRole, setPendingDeleteRole] = useState<{ id: number; name: string; activeRole: number; sessionId: string } | null>(null);
  const roleWorkflowRef = useRef<HTMLDivElement | null>(null);
  const frontCardButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const backCardButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const previousActiveCardIdRef = useRef<number | null>(null);

  // 从 store 获取状态
  const roles = useRoleStore(selectRoles);
  const loading = useRoleStore(selectRoleLoading);
  const refreshing = useRoleStore(selectRoleRefreshing);
  const showRoleSkeleton = useDelayedBusy(loading);
  useWorkflowMotion(roleWorkflowRef, "role-select", [runtime.roleId], true);
  const notice = useRoleStore((state) => state.notice);
  const error = useRoleStore((state) => state.error);
  const loadedRoleList = useRoleStore((state) => state.loadedRoleList);

  const { loadRoles, activateRole, deleteRole, clearNotice, clearError } = useRoleStore();
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const {
    tasks: avatarTasks,
    taskByRole: avatarTaskByRole,
    error: avatarTaskLoadError,
    hasLoaded: hasLoadedAvatarTasks,
  } = useAvatarGenerationTasks({
    enabled: runtime.remoteReady,
    backendPath: runtime.backendPath,
  });
  const handledAvatarTasksRef = useRef(new Set<string>());
  const observedActiveAvatarTasksRef = useRef(new Set<string>());

  // 加载角色列表
  useEffect(() => {
    if (!runtime.runtimeResolved || !runtime.backendPath) return;
    void loadRoles(runtime.roleId && runtime.roleId > 0 ? runtime.roleId : undefined);
  }, [loadRoles, runtime.runtimeResolved, runtime.backendPath, runtime.remoteReady, runtime.roleId]);

  useEffect(() => {
    if (!hasLoadedAvatarTasks) return;
    for (const task of collectUnhandledTerminalAvatarTasks(
      avatarTasks,
      handledAvatarTasksRef.current,
      observedActiveAvatarTasksRef.current,
    )) {
      if (task.state === "succeeded") {
        void loadRoles(task.role_id);
      } else if (task.state === "failed") {
        setToastIsError(true);
        setToastMsg(avatarTaskFailureNotice(task, roles.find(role => role.role_id === task.role_id)?.role_name));
      }
    }
  }, [avatarTasks, hasLoadedAvatarTasks, loadRoles, roles]);

  useEffect(() => {
    if (!avatarTaskLoadError) return;
    setToastIsError(true);
    setToastMsg(avatarTaskLoadError);
  }, [avatarTaskLoadError]);

  useEffect(() => {
    const target = getRoleCardFocusTarget(previousActiveCardIdRef.current, activeCardId);
    previousActiveCardIdRef.current = activeCardId;
    if (!target) return;
    const frame = window.requestAnimationFrame(() => {
      const refs = target.face === "front" ? frontCardButtonRefs.current : backCardButtonRefs.current;
      refs.get(target.roleId)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeCardId]);

  const sortedRoles = useMemo(
    () => [...roles].sort((left, right) => Number(Boolean(left.archived_at)) - Number(Boolean(right.archived_at))
      || getUpdatedAtTimestamp(right.updated_at) - getUpdatedAtTimestamp(left.updated_at)),
    [roles]
  );

  useEffect(() => {
    if (!importedRoleId || !roles.some(role => role.role_id === importedRoleId)) return;
    const button = frontCardButtonRefs.current.get(importedRoleId);
    button?.scrollIntoView({ behavior: reducedMotion ? "instant" : "smooth", block: "nearest", inline: "center" });
    button?.focus({ preventScroll: true });
  }, [importedRoleId, roles, reducedMotion]);

  const operationToast = error?.message || notice || toastMsg;
  const dismissOperationToast = () => {
    if (error) clearError();
    if (notice) clearNotice();
    if (toastMsg) setToastMsg("");
  };

  const handleRequestDelete = (roleId: number, roleName: string) => {
    if (!can("roles.manage")) return;
    clearError();
    setPendingDeleteRole({ id: roleId, name: roleName, activeRole: runtime.roleId, sessionId });
  };

  useEffect(() => {
    if (pendingDeleteRole && (pendingDeleteRole.activeRole !== runtime.roleId
      || pendingDeleteRole.sessionId !== sessionId || pendingDeleteRole.id !== activeCardId)) {
      setPendingDeleteRole(null);
    }
  }, [activeCardId, pendingDeleteRole, runtime.roleId, sessionId]);

  return (
    <div ref={roleWorkflowRef} data-workflow-motion="scope" data-workflow-phase="role-select" className="role-gallery">
      <h1 className="sr-only">角色</h1>
      <SceneReady state={!runtime.remoteReady ? "pending" : error ? "error" : !loadedRoleList ? "pending" : roles.length ? "ready" : "empty"} />
      <T2Toast message={operationToast} tone={error || (!notice && toastIsError) ? "error" : "info"} onDismiss={dismissOperationToast} />
      <div className="role-gallery-tools" aria-label="角色操作">
        <span className="role-gallery-count">{roles.filter(role => !role.archived_at).length} 位角色{roles.some(role => role.archived_at) && ` · ${roles.filter(role => role.archived_at).length} 位暂停`}{refreshing && <span role="status"> · 同步中</span>}</span>
        <div className="role-gallery-create-actions">
        {can("roles.manage") && <RoleCardImport backendPath={runtime.backendPath} enabled={runtime.remoteReady}
          onCompleted={(result, name) => {
            setToastIsError(false);
            setToastMsg(result.action === "skip" ? "已跳过" : result.action === "overwrite" ? `${name}的资料已更新` : `${name} 已导入`);
            if (result.action === "skip") return;
            invalidateImportedRole(result.role_id);
            setActiveCardId(null);
            setImportedRoleId(result.role_id);
            void loadRoles(runtime.roleId > 0 ? runtime.roleId : undefined);
          }} />}
        <T2Button data-guide="role-new" variant="outline" disabled={!can("workshop.generate") || !canVisit("/workshop")} onClick={() => navigate("/workshop", { state: { returnTo: "/roles" } })}>
          <Plus aria-hidden="true" className="size-4" />创建角色
        </T2Button>
        </div>
      </div>
      <div className="role-mobile-snap-rail" aria-label="角色卡片" aria-busy={showRoleSkeleton}>
        {showRoleSkeleton ? <RoleGridSkeleton /> : sortedRoles.length > 0 ? sortedRoles.map((role) => {
          const isArchived = Boolean(role.archived_at);
          const isCurrentConversation = !isArchived && runtime.roleId === role.role_id;
          const isFlipped = activeCardId === role.role_id;
          const isAvatarGenerating = isAvatarTaskActive(avatarTaskByRole.get(role.role_id));
          const cardAccessibility = getRoleCardAccessibilityState(role.role_name, isFlipped);
          const unread = unreadByRoleId[role.role_id] || 0;
          return <article key={role.role_id} className="role-gallery-card" data-current={isCurrentConversation} data-archived={isArchived} data-flipped={isFlipped ? "true" : "false"} data-highlight={role.role_id === (importedRoleId ?? highlightId)}>
            <T2Button data-role-card-front-trigger
              ref={(element) => { if (element) frontCardButtonRefs.current.set(role.role_id, element); else frontCardButtonRefs.current.delete(role.role_id); }}
              id={`role-card-front-${role.role_id}`} type="button" variant="ghost"
              aria-label={`${cardAccessibility.front.ariaLabel}${isCurrentConversation ? "，当前角色" : ""}${isArchived ? "，已暂停" : ""}${unread ? `，${unread} 条未读消息` : ""}`}
              aria-expanded={isFlipped} aria-controls={`role-card-actions-${role.role_id}`}
              aria-hidden={cardAccessibility.front.ariaHidden} inert={cardAccessibility.front.inert} tabIndex={cardAccessibility.front.tabIndex}
              onClick={() => setActiveCardId(role.role_id)} className="role-gallery-trigger" />
            <T2Button data-role-card-back-trigger
              ref={(element) => { if (element) backCardButtonRefs.current.set(role.role_id, element); else backCardButtonRefs.current.delete(role.role_id); }}
              aria-hidden={!isFlipped} inert={!isFlipped} tabIndex={isFlipped ? 0 : -1} type="button" variant="ghost"
              className="role-gallery-trigger" aria-label={`翻回${role.role_name}角色卡正面`} onClick={() => setActiveCardId(null)} />
            <motion.div className="role-gallery-card-body" initial={false}
              animate={{ rotateY: isFlipped ? 180 : 0 }} transition={{ duration: reducedMotion ? 0 : 0.42, ease: [0.22, 0.68, 0.28, 1] }}>
              <div data-role-card-front-visual aria-hidden="true" className="role-gallery-face role-gallery-front">
                <div className="role-gallery-portrait">
                  <RoleAvatarMedia assetReference={role.portrait_url || role.avatar_url} backendPath={runtime.backendPath}
                    alt={role.role_name} roleId={role.role_id} className="role-gallery-image"
                    fallback={<div className="role-gallery-placeholder"><span className="role-gallery-monogram">{Array.from(role.role_name.trim())[0]}</span></div>} />
                  <div className="role-gallery-badges">
                    {isCurrentConversation && <span><Check size={13} />当前</span>}
                    {isArchived && <span>已暂停</span>}
                    {unread > 0 && <span className="role-gallery-unread">{unread > 99 ? "99+" : unread} 未读</span>}
                  </div>
                  {isAvatarGenerating && <div className="role-gallery-generating"><Loader2 size={16} className="animate-spin" />画像生成中</div>}
                </div>
                <div className="role-gallery-caption"><div><h2>{role.role_name}</h2><span>点击翻面</span></div><RotateCcw size={18} /></div>
              </div>
              <div id={`role-card-actions-${role.role_id}`} role="group" aria-label={cardAccessibility.back.ariaLabel}
                aria-hidden={cardAccessibility.back.ariaHidden} inert={cardAccessibility.back.inert} className="role-gallery-face role-gallery-back">
                <div className="role-gallery-back-heading"><span>{isCurrentConversation ? "当前角色" : isArchived ? "已暂停" : "角色卡片"}</span><h2>{role.role_name}</h2></div>
                {isArchived && <p className="mb-3 line-clamp-3 break-words text-sm text-muted-foreground">{role.background_summary || "暂无角色简介"}</p>}
                <div className="role-gallery-actions">
                  {!isArchived && <T2Button variant="game" disabled={activatingId !== null || isCurrentConversation && !canVisit("/chat")} onClick={() => {
                    if (isCurrentConversation) { navigate("/chat"); return; }
                    setActivatingId(role.role_id);
                    void activateRole(role.role_id, runtime.backendPath).then(() => setActiveCardId(null)).catch(() => undefined).finally(() => setActivatingId(null));
                  }}>
                    {activatingId === role.role_id ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                    {activatingId === role.role_id ? "切换中…" : isCurrentConversation ? "继续聊天" : "设为当前"}
                  </T2Button>}
                  {canVisit(`/roles/${role.role_id}/edit`) && <T2Button variant="outline" onClick={() => navigate(`/roles/${role.role_id}/edit`)}><BookOpen className="size-4" />查看资料</T2Button>}
                </div>
                <div className="role-gallery-back-footer">
                  <T2Button type="button" variant="ghost" className="role-gallery-delete"
                    aria-label={`删除角色：${role.role_name}`} disabled={!can("roles.manage") || activatingId !== null || isAvatarGenerating}
                    onClick={() => handleRequestDelete(role.role_id, role.role_name)}><Trash2 size={17} />删除角色</T2Button>
                  <T2Button variant="ghost" onClick={() => setActiveCardId(null)}><ArrowLeft size={16} />翻回正面</T2Button>
                </div>
              </div>
            </motion.div>
          </article>;
        }) : !loadedRoleList ? (
          <div className="role-gallery-empty">
            <div className="relative w-full max-w-[440px] rounded-[var(--t2-radius-card,4px)] border border-[var(--t2-line)] bg-[var(--t2-panel)] p-6 text-left shadow-[var(--t2-shadow)]">
              <div className="mb-5 flex items-center justify-between border-b border-[var(--t2-line)] pb-3">
                <span className="text-xs font-medium tracking-[0.02em] text-[var(--t2-ink-3)]">
                  角色列表
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--t2-border-accent)] bg-[var(--t2-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--t2-accent)]">
                  加载失败
                </span>
              </div>
              <div className="flex items-start gap-4">
                <div className="grid size-11 shrink-0 place-items-center rounded-[var(--t2-radius-control,4px)] border border-[var(--t2-line-strong)] bg-[var(--t2-surface-soft)] text-[var(--t2-ink-2)]" aria-hidden="true">
                  <UserRound size={20} strokeWidth={1.5} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold tracking-[-0.01em] text-[var(--t2-ink)]">角色列表暂时无法读取</p>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--t2-ink-2)]">
                    你仍可直接创建角色，或点击下方按钮重新加载。
                  </p>
                </div>
              </div>
              <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--t2-line)] pt-4">
                <T2Button variant="outline" size="sm" disabled={loading} onClick={() => void loadRoles(runtime.roleId > 0 ? runtime.roleId : undefined)}>重新加载</T2Button>
                {can("workshop.generate") && canVisit("/workshop") && (
                  <T2Button variant="game" size="sm" onClick={() => navigate("/workshop", { state: { returnTo: "/roles" } })}>
                    <Plus size={14} />创建角色
                  </T2Button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="role-gallery-empty">
            <div className="relative w-full max-w-[440px] rounded-[var(--t2-radius-card,4px)] border border-[var(--t2-line)] bg-[var(--t2-panel)] p-6 text-left shadow-[var(--t2-shadow)]">
              <div className="mb-5 flex items-center justify-between border-b border-[var(--t2-line)] pb-3">
                <span className="text-xs font-medium tracking-[0.02em] text-[var(--t2-ink-3)]">
                  角色列表
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--t2-border-accent)] bg-[var(--t2-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--t2-accent)]">
                  暂无角色
                </span>
              </div>
              <div className="flex items-start gap-4">
                <div className="grid size-11 shrink-0 place-items-center rounded-[var(--t2-radius-control,4px)] border border-[var(--t2-line-strong)] bg-[var(--t2-surface-soft)] text-[var(--t2-ink-2)]" aria-hidden="true">
                  <UserRound size={20} strokeWidth={1.5} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold tracking-[-0.01em] text-[var(--t2-ink)]">还没有角色</p>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--t2-ink-2)]">
                    前往角色工坊创建角色，或从右上角导入已有角色卡。
                  </p>
                </div>
              </div>
              {can("workshop.generate") && canVisit("/workshop") && (
                <div className="mt-6 flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--t2-line)] pt-4">
                  <T2Button variant="game" size="sm" onClick={() => navigate("/workshop", { state: { returnTo: "/roles" } })}>
                    创建角色<Plus size={14} />
                  </T2Button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {pendingDeleteRole && pendingDeleteRole.activeRole === runtime.roleId
        && pendingDeleteRole.sessionId === sessionId && pendingDeleteRole.id === activeCardId
        && can("roles.manage") && <RoleDeleteDialog
          roleId={pendingDeleteRole.id} roleName={pendingDeleteRole.name} shared={sharedGallery}
          backendPath={runtime.backendPath} sessionId={sessionId}
          onClose={() => setPendingDeleteRole(null)}
          onDelete={async proof => {
            const success = await deleteRole(pendingDeleteRole.id, runtime.backendPath, proof, sessionId);
            if (success) setActiveCardId(null);
            return success;
          }} />}
    </div>
  );
}
