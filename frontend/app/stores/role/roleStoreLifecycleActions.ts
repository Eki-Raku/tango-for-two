/**
 * roleStore 生命周期动作 —— 角色列表 / 角色详情 / 删除角色。
 *
 * 职责：承载 loadRoles（列表加载 + 缓存 + 自动补齐详情）、loadRole
 * （详情单飞去重 + 缓存）与 deleteRole（删除 + 缓存失效 + 本地降级切换）。
 *
 * 边界：删除最后一个角色后清空本地选择。会话作用域 / 缓存键 / 单例管理器等宿主能力以
 * 同名解构参数注入（helpers），本模块对主模块仅 `import type`，无运行时环。
 */

import {
  roleApi,
  type RoleDetail,
  type RoleListItem,
} from "~/lib/api";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { readLocalChatRole, rememberLocalChatRole } from "~/lib/api/local-chat";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { getRuntimeConfig, persistRuntimeConfig } from "~/lib/runtime-config";
import type { StoreApi } from "zustand";
import { useAuthStore } from "../authStore";
import type { EventType, RoleState } from "../roleStore";

/** zustand setState 的类型别名。 */
export type RoleStoreSet = StoreApi<RoleState>["setState"];
/** zustand getState 的类型别名。 */
export type RoleStoreGet = StoreApi<RoleState>["getState"];

/** 生命周期动作依赖的宿主能力（会话作用域 / 缓存 / 去重 / 单例管理器）。 */
export type RoleLifecycleHelpers = {
  ensureRoleSessionScope: () => { key: string; generation: number } | null;
  roleSessionIsCurrent: (scope: { key: string; generation: number }) => boolean;
  getCacheKey: (roleId: number, sessionKey: string) => string;
  getRolesCacheKey: (sessionKey: string) => string;
  pickInitialRoleId: (roles: RoleListItem[], selectedRoleId: number | null) => number | null;
  cacheManager: import("../utils").CacheManager;
  deduplicator: import("../utils").RequestDeduplicator;
  roleDetailRequests: Map<string, Promise<boolean>>;
  eventTypes: ReadonlyArray<{ key: EventType; label: string; note: string }>;
};

/**
 * 创建生命周期动作集合，展开进 useRoleStore。
 * @param helpers 宿主能力（与主模块模块级助手同名绑定，动作体逐字引用）。
 * @param set zustand setState。
 * @param get zustand getState。
 */
export function createRoleLifecycleActions(
  {
    ensureRoleSessionScope,
    roleSessionIsCurrent,
    getCacheKey,
    getRolesCacheKey,
    pickInitialRoleId,
    cacheManager,
    deduplicator,
    roleDetailRequests,
    eventTypes: EVENT_TYPES,
  }: RoleLifecycleHelpers,
  set: RoleStoreSet,
  get: RoleStoreGet,
): Pick<RoleState, "loadRoles" | "loadRole" | "deleteRole"> {
  let listGeneration = 0;
  const forgetDetail = (roleId: number, scope: string) => {
    const key = getCacheKey(roleId, scope);
    cacheManager.invalidate(key);
    deduplicator.cancel(key);
    roleDetailRequests.delete(key);
  };
  return {
      loadRoles: async (preferredRoleId?: number) => {
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) return;
        const generation = ++listGeneration;
        const cacheKey = getRolesCacheKey(requestScope.key);

        // 检查缓存
        const cached = cacheManager.get<RoleListItem[]>(cacheKey);
        if (cached && !get().loadedRoleList) {
          set({ roles: cached, loadedRoleList: true });
        }

        const hasCachedRoles = cached ? true : get().loadedRoleList || get().roles.length > 0;
        set({ loading: !hasCachedRoles, refreshing: hasCachedRoles, error: null });

        try {
          const list = await roleApi.fetchList();
          if (!roleSessionIsCurrent(requestScope) || generation !== listGeneration) return;

          const previousState = get();
          const present = new Set(list.map(role => role.role_id));
          const removed = (id: number | null | undefined) => Boolean(id && !present.has(id));
          const previousById = new Map<number, RoleListItem>();
          for (const role of previousState.roles) {
            if (!previousById.has(role.role_id)) previousById.set(role.role_id, role);
            if (removed(role.role_id)) forgetDetail(role.role_id, requestScope.key);
          }
          for (const id of [previousState.loadedRoleId, previousState.requestedRoleId]) {
            if (id && removed(id)) forgetDetail(id, requestScope.key);
          }
          for (const role of list) {
            const detailKey = getCacheKey(role.role_id, requestScope.key);
            const previous = previousById.get(role.role_id);
            const cachedDetail = cacheManager.get<RoleDetail>(detailKey);
            if (Boolean(previous?.archived_at) !== Boolean(role.archived_at)
              || cachedDetail && Boolean(cachedDetail.archived_at) !== Boolean(role.archived_at)
              || get().currentRole?.role_id === role.role_id && Boolean(get().currentRole?.archived_at) !== Boolean(role.archived_at)) {
              forgetDetail(role.role_id, requestScope.key);
              if (get().currentRole?.role_id === role.role_id) set({ currentRole: null, loadedSnapshot: null, loadedRoleId: null });
            }
          }
          const runtime = getRuntimeConfig();
          const activeRole = list.find(role => role.role_id === runtime.roleId);
          if (!localGameReadsEnabled() && runtime.roleId > 0 && (!activeRole || activeRole.archived_at)) {
            persistRuntimeConfig({ roleId: 0, roleName: "", companionName: "" });
          } else if (activeRole && activeRole.role_name !== runtime.roleName) {
            persistRuntimeConfig({ roleName: activeRole.role_name });
          }

          // 缓存结果
          cacheManager.set(cacheKey, list, 5 * 60 * 1000); // 5分钟缓存

          const clearLoaded = removed(previousState.currentRole?.role_id) || removed(previousState.loadedRoleId);
          set({
            roles: list, loadedRoleList: true, verifiedRosterScope: requestScope.key, loading: false, refreshing: false,
            ...(clearLoaded ? { currentRole: null, loadedSnapshot: null, loadedRoleId: null,
              relationshipState: null, relationshipSummary: "", saving: false, isEditing: false, error: null, notice: "" } : {}),
            ...(removed(previousState.selectedRoleId) ? { selectedRoleId: null } : {}),
            ...(removed(previousState.requestedRoleId) ? { requestedRoleId: null } : {}),
          });
          const account = useAuthStore.getState().user?.user_id;
          if (localGameReadsEnabled() && account) {
            const remembered = readLocalChatRole(runtime.backendPath, account);
            if (remembered > 0 && !list.some(role => role.role_id === remembered && !role.archived_at)) {
              rememberLocalChatRole(runtime.backendPath, account, pickInitialRoleId(list, null) ?? 0);
            }
          }

          // 如果详情尚未加载，自动补齐当前应展示的角色详情
          const { selectedRoleId, currentRole } = get();
          const nextRoleId = preferredRoleId && list.some(role => role.role_id === preferredRoleId)
            ? preferredRoleId : pickInitialRoleId(list, selectedRoleId);
          if (nextRoleId && currentRole?.role_id !== nextRoleId) {
            await get().loadRole(nextRoleId);
          }
        } catch (err) {
          if (!roleSessionIsCurrent(requestScope) || generation !== listGeneration) return;
          set({
            error: {
              message: errorUserMessage(err, "角色列表加载失败"),
              timestamp: Date.now(),
            },
            loading: false,
            refreshing: false,
          });
        }
      },

      // 加载角色详情
      loadRole: async (roleId: number, { fresh = false } = {}) => {
        if (!roleId) return false;
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) return false;
        const detailRequestKey = getCacheKey(roleId, requestScope.key);

        const { currentRole } = get();
        if (!fresh && currentRole?.role_id === roleId) {
          set({ selectedRoleId: roleId, requestedRoleId: roleId, loadedRoleId: roleId, error: null });
          return true;
        }

        const pending = roleDetailRequests.get(detailRequestKey);
        if (pending) {
          set({ selectedRoleId: roleId, requestedRoleId: roleId, error: null });
          return pending;
        }

        const cacheKey = detailRequestKey;
        const cached = fresh ? undefined : cacheManager.get<RoleDetail>(cacheKey);
        if (cached) {
          set({
            currentRole: cached,
            loadedSnapshot: cached,
            selectedRoleId: roleId,
            loadedRoleId: roleId,
            requestedRoleId: roleId,
            selectedEventType: cached.event_deltas[0]?.delta_type as EventType || EVENT_TYPES[0].key,
            isEditing: false,
            error: null,
          });
          return true;
        }

        set({ selectedRoleId: roleId, requestedRoleId: roleId, error: null });

        const requestTask = (async () => {
          const controller = deduplicator.create(cacheKey);

          try {
            const detail = await roleApi.fetchDetail(roleId);

            if (controller.signal.aborted || !roleSessionIsCurrent(requestScope) || get().requestedRoleId !== roleId) return false;

            cacheManager.set(cacheKey, detail, 3 * 60 * 1000);

            set({
              currentRole: detail,
              loadedSnapshot: detail,
              selectedRoleId: roleId,
              loadedRoleId: roleId,
              requestedRoleId: roleId,
              selectedEventType: detail.event_deltas[0]?.delta_type as EventType || EVENT_TYPES[0].key,
              isEditing: false,
            });
            return true;
          } catch (err) {
            if (controller.signal.aborted || !roleSessionIsCurrent(requestScope) || get().requestedRoleId !== roleId) return false;

            set({
              error: {
                message: errorUserMessage(err, "角色详情加载失败"),
                timestamp: Date.now(),
              },
            });
            return false;
          } finally {
            deduplicator.release(cacheKey, controller);
          }
        })();

        roleDetailRequests.set(detailRequestKey, requestTask);

        try {
          return await requestTask;
        } finally {
          if (roleDetailRequests.get(detailRequestKey) === requestTask) {
            roleDetailRequests.delete(detailRequestKey);
          }
        }
      },

      // 删除角色
      deleteRole: async (roleId?, backendPath?, proof?, sessionId?) => {
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) return false;
        const { selectedRoleId } = get();
        const targetRoleId = roleId ?? selectedRoleId;
        if (!targetRoleId) return false;

        let removalNotice = "角色已删除";
        try {
          let cleanupFailure: unknown;
          try {
            const result = await roleApi.delete(targetRoleId, backendPath, proof, sessionId);
            if (result?.cleanup_pending) removalNotice = "角色记录已删除，私有图片正在清理。";
          } catch (err) {
            // 这一明确结果表示角色删除已提交，仅剩旧资源清理；不能再次要求删角。
            if (!isApiError(err) || err.errorCode !== "SYS-2013") throw err;
            cleanupFailure = err;
          }
          if (!roleSessionIsCurrent(requestScope)) return false;

          ++listGeneration;
          cacheManager.invalidate(getRolesCacheKey(requestScope.key));
          forgetDetail(targetRoleId, requestScope.key);

          const activeRoleId = getRuntimeConfig().roleId;
          const remainingRoles = get().roles.filter(role => role.role_id !== targetRoleId);
          const nextRole = remainingRoles.find(role => !role.archived_at);
          const deletingLoadedRole = get().currentRole?.role_id === targetRoleId;
          set({
            roles: remainingRoles,
            notice: removalNotice,
            loading: false,
            refreshing: false,
            ...((deletingLoadedRole || !nextRole)
              ? { currentRole: null, loadedSnapshot: null, selectedRoleId: null, loadedRoleId: null, requestedRoleId: null }
              : get().requestedRoleId === targetRoleId ? { requestedRoleId: null } : {}),
            ...((targetRoleId === activeRoleId || !nextRole)
              ? { relationshipState: null, relationshipSummary: "" }
              : {}),
            isEditing: false,
          });

          if (!nextRole) {
            persistRuntimeConfig({ roleId: 0, roleName: "", companionName: "" });
          } else if (targetRoleId === activeRoleId) {
            try {
              await get().activateRole(nextRole.role_id, backendPath);
            } catch {
              if (!roleSessionIsCurrent(requestScope)) return false;
              const fallback = get().currentRole;
              // 删除已提交，后台同步失败时也不能继续指向已删除的角色。
              if (getRuntimeConfig().roleId === targetRoleId) {
                persistRuntimeConfig(fallback?.role_id === nextRole.role_id && !fallback.archived_at
                  ? { roleId: fallback.role_id, roleName: fallback.role_name,
                      companionName: fallback.companion_name?.trim() ?? "" }
                  : { roleId: 0, roleName: "", companionName: "" });
              }
              set({ notice: `${removalNotice}。后台同步失败，请重新确认当前角色。` });
            }
          }
          if (cleanupFailure && roleSessionIsCurrent(requestScope)) {
            set({ notice: "", error: { message: errorUserMessage(cleanupFailure), timestamp: Date.now() } });
          }
          if (localGameReadsEnabled()) await get().loadRoles();
          return true;
        } catch (err) {
          if (!roleSessionIsCurrent(requestScope)) return false;
          set({
            error: {
              message: errorUserMessage(err, "角色删除失败"),
              timestamp: Date.now(),
            },
          });
          throw err;
        }
      },
  };
}
