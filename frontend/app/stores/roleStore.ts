import { create, type StoreApi } from "zustand";
import { devtools } from "zustand/middleware";
import {
  api,
  roleApi,
  type BasePoint,
  type RoleDetail,
  type RoleMediaOptions,
  type RoleMediaResponse,
  type RoleListItem,
  type RoleVisualReferencesResponse,
} from "~/lib/api";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { localGameReadsEnabled } from "~/lib/api/transport";
import { rememberLocalChatRole } from "~/lib/api/local-chat";
import { currentAccountScopeKey } from "~/lib/account-scope";
import { AUTH_SESSION_CHANGED_EVENT } from "~/lib/auth-tokens";
import { getRuntimeConfig, persistRuntimeConfig } from "~/lib/runtime-config";
import { useAuthStore } from "./authStore";
import {
  CacheManager,
  OptimisticUpdateManager,
  RequestDeduplicator,
  type StoreError,
} from "./utils";
import { createRoleLifecycleActions } from "./role/roleStoreLifecycleActions";
import { createRoleVisualActions } from "./role/roleStoreVisualActions";
import { buildRoleSavePayload, createDefaultRole } from "./role/roleSavePayload";

export { buildRoleSavePayload } from "./role/roleSavePayload";

import { EVENT_TYPES, type EventType } from "./role/roleAffectMetadata";
export { EVENT_TYPES, BASE_DIMENSIONS, DELTA_DIMENSIONS } from "./role/roleAffectMetadata";
export type { EventType } from "./role/roleAffectMetadata";

type SaveRoleOptions = {
  personalityField?: "base_point" | "event_deltas";
  onDeveloperRevisionSaved?: (previous: string, revision: string) => void;
};

export interface RoleState {
  // 数据
  roles: RoleListItem[];
  currentRole: RoleDetail | null;
  loadedSnapshot: RoleDetail | null;
  selectedRoleId: number | null;
  loadedRoleId: number | null;
  requestedRoleId: number | null;
  loadedRoleList: boolean;
  verifiedRosterScope: string;
  
  // 关系状态
  relationshipState: BasePoint | null;
  relationshipSummary: string;
  
  // UI 状态
  loading: boolean;
  refreshing: boolean;
  saving: boolean;
  isEditing: boolean;
  error: StoreError | null;
  notice: string;
  
  // 事件选择
  selectedEventType: EventType;
  
  // 动作
  loadRoles: (preferredRoleId?: number) => Promise<void>;
  loadRole: (roleId: number, options?: { fresh?: boolean }) => Promise<boolean>;
  refreshRoleMedia: (roleId: number) => Promise<void>;
  activateRole: (roleId: number, backendPath?: string) => Promise<void>;
  createRole: () => void;
  saveRole: (options?: SaveRoleOptions) => Promise<boolean>;
  deleteRole: (roleId?: number, backendPath?: string, proof?: import("~/lib/api/role").RoleDeletionConfirmation | null, sessionId?: string) => Promise<boolean>;
  uploadRoleImages: (roleId: number, portraitFile: File, avatarFile: File, options?: RoleMediaOptions) => Promise<RoleMediaResponse | undefined>;
  uploadRoleVisualReference: (roleId: number, file: File) => Promise<RoleVisualReferencesResponse>;
  deleteRoleVisualReference: (roleId: number, url: string) => Promise<RoleVisualReferencesResponse>;
  updateCurrentRole: (updates: Partial<RoleDetail>) => void;
  updateBasePoint: (key: keyof BasePoint, value: number) => void;
  updateEventDelta: (deltaType: string, key: keyof BasePoint, value: number) => void;
  resetEventDelta: (deltaType: string) => void;
  setSelectedEventType: (type: EventType) => void;
  clearError: () => void;
  clearNotice: () => void;
}

const cacheManager = new CacheManager();
const deduplicator = new RequestDeduplicator();
const optimisticManager = new OptimisticUpdateManager<RoleDetail>();
const roleDetailRequests = new Map<string, Promise<boolean>>();
let roleSaveGeneration = 0;
let roleActivationQueue: Promise<void> = Promise.resolve();
let activeRoleSessionKey = "";
let roleSessionGeneration = 0;

const getCacheKey = (roleId: number, sessionKey: string) =>
  `role:${roleId}:scope:${encodeURIComponent(sessionKey)}`;
const getRolesCacheKey = (sessionKey: string) =>
  `roles:list:scope:${encodeURIComponent(sessionKey)}`;

const roleSessionResetPatch = () => ({
  roles: [],
  currentRole: null,
  loadedSnapshot: null,
  selectedRoleId: null,
  loadedRoleId: null,
  requestedRoleId: null,
  loadedRoleList: false,
  verifiedRosterScope: "",
  relationshipState: null,
  relationshipSummary: "",
  loading: false,
  refreshing: false,
  saving: false,
  isEditing: false,
  error: null,
  notice: "",
});

function resolveRoleSessionKey(): string {
  return currentAccountScopeKey(
    getRuntimeConfig().backendPath,
    useAuthStore.getState().user?.user_id,
  );
}

function resetRoleSessionBoundary(nextSessionKey = ""): void {
  activeRoleSessionKey = nextSessionKey;
  roleSessionGeneration += 1;
  deduplicator.cancelAll();
  cacheManager.clear();
  roleDetailRequests.clear();
  roleActivationQueue = Promise.resolve();
  useRoleStore.setState(roleSessionResetPatch());
}

function ensureRoleSessionScope(): { key: string; generation: number } | null {
  const key = resolveRoleSessionKey();
  if (!key) {
    if (activeRoleSessionKey) resetRoleSessionBoundary();
    return null;
  }
  if (!activeRoleSessionKey) {
    activeRoleSessionKey = key;
    roleSessionGeneration += 1;
  } else if (key !== activeRoleSessionKey) {
    resetRoleSessionBoundary(key);
  }
  return { key, generation: roleSessionGeneration };
}

function roleSessionIsCurrent(scope: { key: string; generation: number }): boolean {
  return scope.key === activeRoleSessionKey
    && scope.generation === roleSessionGeneration
    && scope.key === resolveRoleSessionKey();
}

const pickInitialRoleId = (roles: RoleListItem[], selectedRoleId: number | null) => {
  const living = roles.filter((role) => !role.archived_at); // 旧归档角色不能作为当前聊天对象
  if (living.length === 0) return null;
  if (selectedRoleId && living.some((role) => role.role_id === selectedRoleId)) return selectedRoleId;
  return living[0].role_id;
};

const lifecycleHelpers = {
  ensureRoleSessionScope,
  roleSessionIsCurrent,
  getCacheKey,
  getRolesCacheKey,
  pickInitialRoleId,
  cacheManager,
  deduplicator,
  roleDetailRequests,
  eventTypes: EVENT_TYPES,
};

const visualHelpers = {
  subscribe: ((listener) => useRoleStore.subscribe(listener)) as StoreApi<RoleState>["subscribe"],
  ensureRoleSessionScope,
  roleSessionIsCurrent,
  getCacheKey,
  getRolesCacheKey,
  cacheManager,
};

export const useRoleStore = create<RoleState>()(
  devtools<RoleState>(
    (set, get) => ({
      ...roleSessionResetPatch(),
      selectedEventType: EVENT_TYPES[0].key,

      ...createRoleLifecycleActions(lifecycleHelpers, set, get),


      activateRole: async (roleId, backendPath) => {
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) return;
        let localApplied = false;
        const activation = roleActivationQueue.catch(() => undefined).then(async () => {
          if (!roleSessionIsCurrent(requestScope)) return;
          set({ notice: "" });
          await get().loadRole(roleId);
          if (!roleSessionIsCurrent(requestScope)) return;
          const { currentRole, requestedRoleId } = get();
          if (requestedRoleId !== roleId || currentRole?.role_id !== roleId) {
            throw new Error("角色详情尚未加载完成");
          }
          if (currentRole.archived_at) throw new Error("这位角色当前不可联络");

          if (!localGameReadsEnabled()) await api.saveLocalConfig({ role_id: roleId }, backendPath);
          if (!roleSessionIsCurrent(requestScope)) return;

          if (localGameReadsEnabled()) {
            const accountId = useAuthStore.getState().user?.user_id;
            if (!accountId) return;
            rememberLocalChatRole(backendPath ?? getRuntimeConfig().backendPath, accountId, roleId);
          } else persistRuntimeConfig({
            roleId,
            roleName: currentRole.role_name,
            companionName: currentRole.companion_name?.trim() ?? "",
          });
          localApplied = true;
          set({ selectedRoleId: roleId, error: null });
          set({ notice: `已切换到 ${currentRole.role_name}` });
          if (localGameReadsEnabled() && !get().roles.some(role => role.role_id === roleId)) {
            void get().loadRoles(roleId);
          }
        });
        roleActivationQueue = activation.then(() => undefined, () => undefined);
        try {
          await activation;
        } catch (err) {
          if (!roleSessionIsCurrent(requestScope)) return;
          set({
            error: {
              message: errorUserMessage(err, localApplied ? "当前角色已切换，后台同步失败" : "当前角色切换失败"),
              timestamp: Date.now(),
            },
            notice: localApplied ? "当前角色已切换，后台同步失败" : "",
          });
          throw err;
        }
      },

      // 创建新角色
      createRole: () => {
        const newRole = createDefaultRole();
        set({
          selectedRoleId: null,
          loadedRoleId: null,
          requestedRoleId: null,
          currentRole: newRole,
          loadedSnapshot: newRole,
          relationshipState: null,
          relationshipSummary: "",
          selectedEventType: EVENT_TYPES[0].key,
          isEditing: true,
          notice: "",
        });
      },

      // 保存角色
      saveRole: async (options?: SaveRoleOptions) => {
        const requestScope = ensureRoleSessionScope();
        if (!requestScope) return false;
        const { currentRole } = get();
        if (!currentRole || get().saving) return false;
        const generation = ++roleSaveGeneration;
        const snapshot = get().loadedSnapshot;
        let viewStillOwned = true;
        const releaseBusy = () => {
          if (get().saving && roleSessionIsCurrent(requestScope) && generation === roleSaveGeneration) set({ saving: false });
        };
        const unsubscribe = useRoleStore.subscribe(state => {
          if (state.loadedSnapshot !== snapshot || state.currentRole?.role_id !== currentRole.role_id ||
            (state.requestedRoleId && state.requestedRoleId !== currentRole.role_id)) {
            viewStillOwned = false;
            releaseBusy();
          }
        });
        const ownsView = () => viewStillOwned && roleSessionIsCurrent(requestScope) &&
          generation === roleSaveGeneration && get().loadedSnapshot === snapshot &&
          get().currentRole?.role_id === currentRole.role_id &&
          (!get().requestedRoleId || get().requestedRoleId === currentRole.role_id);
        const optimisticId = `${requestScope.key}:role-${currentRole.role_id}:save-${generation}`;
        set({ saving: true, error: null, notice: "" });

        try {
          // 乐观更新
          optimisticManager.apply(optimisticId, currentRole, currentRole);

          const field = options?.personalityField;
          let savedRole: RoleDetail;
          if (field) {
            const result = await roleApi.savePersonality(currentRole.role_id, {
              [field]: currentRole[field], revision: snapshot?.debug_revision,
            });
            savedRole = { ...(snapshot ?? currentRole), role_id: result.role_id, debug_revision: result.debug_revision,
              [field]: currentRole[field] };
          } else {
            const payload = buildRoleSavePayload(
              { ...currentRole, profile_revision: snapshot?.profile_revision }, false, get().loadedRoleId === null,
            );
            savedRole = await roleApi.save(payload);
          }
          if (roleSessionIsCurrent(requestScope)) {
            cacheManager.invalidate(getRolesCacheKey(requestScope.key));
            cacheManager.invalidate(getCacheKey(savedRole.role_id, requestScope.key));
          }
          if (!ownsView()) {
            releaseBusy();
            optimisticManager.rollback(optimisticId);
            return false;
          }
          const draft = get().currentRole ?? currentRole;
          const visibleRole = field ? { ...draft, debug_revision: savedRole.debug_revision } : {
            ...savedRole,
            ...Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== currentRole[key as keyof RoleDetail])),
            ...(snapshot && draft.base_point !== snapshot.base_point ? { base_point: draft.base_point } : {}),
            ...(snapshot && draft.event_deltas !== snapshot.event_deltas ? { event_deltas: draft.event_deltas } : {}),
          };
          
          // 确认乐观更新
          optimisticManager.confirm(optimisticId);

          cacheManager.set(getCacheKey(savedRole.role_id, requestScope.key), savedRole, 3 * 60 * 1000);

          if (field && snapshot?.debug_revision && savedRole.debug_revision) {
            options?.onDeveloperRevisionSaved?.(snapshot.debug_revision, savedRole.debug_revision);
          }
          set({
            currentRole: visibleRole,
            loadedSnapshot: savedRole,
            notice: "角色已保存",
            selectedRoleId: savedRole.role_id,
            loadedRoleId: savedRole.role_id,
            requestedRoleId: savedRole.role_id,
            isEditing: false,
            saving: false,
          });

          const runtime = getRuntimeConfig();
          if (!field && runtime.roleId === savedRole.role_id) {
            persistRuntimeConfig({
              roleName: savedRole.role_name,
              companionName: savedRole.companion_name?.trim() ?? "",
            });
          }

          await get().loadRoles();
          return true;
        } catch (err) {
          // 回滚乐观更新
          optimisticManager.rollback(optimisticId);
          if (!ownsView()) { releaseBusy(); return false; }
          if (isApiError(err) && err.errorCode === "SHARED_ROLE_UNAVAILABLE") {
            await get().loadRoles();
            if (!ownsView()) { releaseBusy(); return false; }
          }

          set({
            error: {
              message: errorUserMessage(err, "角色保存失败"),
              timestamp: Date.now(),
            },
            saving: false,
          });
          throw err;
        } finally { unsubscribe(); }
      },

      ...createRoleVisualActions(visualHelpers, set, get),

      // 更新当前角色
      updateCurrentRole: (updates: Partial<RoleDetail>) => {
        set((state) => ({
          currentRole: state.currentRole
            ? { ...state.currentRole, ...updates }
            : null,
        }));
      },

      // 更新基础点
      updateBasePoint: (key: keyof BasePoint, value: number) => {
        set((state) => ({
          currentRole: state.currentRole
            ? {
                ...state.currentRole,
                base_point: {
                  ...state.currentRole.base_point,
                  [key]: value,
                },
              }
            : null,
        }));
      },

      // 更新事件增量
      updateEventDelta: (deltaType: string, key: keyof BasePoint, value: number) => {
        set((state) => ({
          currentRole: state.currentRole
            ? {
                ...state.currentRole,
                event_deltas: state.currentRole.event_deltas.map((item) =>
                  item.delta_type === deltaType ? { ...item, [key]: value } : item
                ),
              }
            : null,
        }));
      },

      // 重置事件增量
      resetEventDelta: (deltaType: string) => {
        set((state) => ({
          currentRole: state.currentRole
            ? {
                ...state.currentRole,
                event_deltas: state.currentRole.event_deltas.map((item) =>
                  item.delta_type === deltaType
                    ? {
                        delta_type: deltaType,
                        valence: 0,
                        arousal: 0,
                        control: 0,
                        trust: 0,
                        distance: 0,
                        boundary: 0,
                      }
                    : item
                ),
              }
            : null,
        }));
      },

      // 设置选中事件类型
      setSelectedEventType: (type: EventType) => {
        set({ selectedEventType: type });
      },

      // 清除错误
      clearError: () => set({ error: null }),

      // 清除通知
      clearNotice: () => set({ notice: "" }),
    }),
    { name: "role-store" }
  )
);

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener(AUTH_SESSION_CHANGED_EVENT, () => resetRoleSessionBoundary());
}

/** 外部导入已提交后，仅清除受影响角色的详情和列表缓存。 */
export function invalidateImportedRole(roleId: number) {
  const scope = ensureRoleSessionScope();
  if (!scope) return;
  const key = getCacheKey(roleId, scope.key);
  cacheManager.invalidate(key);
  cacheManager.invalidate(getRolesCacheKey(scope.key));
  deduplicator.cancel(key);
  roleDetailRequests.delete(key);
  if (useRoleStore.getState().currentRole?.role_id === roleId) {
    useRoleStore.setState({ currentRole: null, loadedSnapshot: null, loadedRoleId: null });
  }
}

// 导出选择器
export const selectRoles = (state: RoleState) => state.roles;
export const selectCurrentRole = (state: RoleState) => state.currentRole;
export const selectRoleLoading = (state: RoleState) => state.loading;
export const selectRoleRefreshing = (state: RoleState) => state.refreshing;
export const selectRoleSaving = (state: RoleState) => state.saving;
