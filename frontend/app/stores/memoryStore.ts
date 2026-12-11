import { create } from "zustand";
import { devtools } from "zustand/middleware";
import {
  memoryApi,
  type MemoryAction,
  type MemoryDashboard,
  type MemoryProvenance,
  type MemoryRecord,
} from "~/lib/api";
import { errorUserMessage } from "~/lib/api-error";
import {
  DASHBOARD_CACHE_TTL_MS,
  RequestDeduplicator,
  dashboardCache,
  dashboardCacheKey,
  type StoreError,
} from "./utils";
import { resolvePageLoadStart } from "./pageLoadState";
import { useAuthStore } from "./authStore";
import { useChatStore } from "./chatStore";

// 记忆状态
export interface MemoryState {
  // 数据
  dashboard: MemoryDashboard | null;
  shortTerm: MemoryRecord[];
  longTerm: MemoryRecord[];
  diary: MemoryRecord[];
  loadedRoleId: number | null;
  requestedRoleId: number | null;
  loadedScopeKey: string | null;
  requestedScopeKey: string | null;
  
  // UI 状态
  loading: boolean;
  refreshing: boolean;
  syncing: boolean;
  error: StoreError | null;
  notice: string;
  
  // 动作
  loadDashboard: (roleId: number, preserveNotice?: boolean) => Promise<void>;
  syncMemory: (roleId: number, companionName: string, force?: boolean) => Promise<void>;
  forgetMemory: (id: number, roleId: number) => Promise<void>;
  updateMemory: (
    id: number,
    roleId: number,
    payload: { expected_revision_id?: string; summary?: string; title?: string; content?: string; tags?: string[]; importance?: number },
  ) => Promise<void>;
  loadMemoryProvenance: (id: number, roleId: number) => Promise<MemoryProvenance>;
  setMemoryAction: (id: number, roleId: number, action: MemoryAction, enabled?: boolean) => Promise<MemoryRecord | undefined>;
  clearError: () => void;
  clearNotice: () => void;
  invalidateCache: () => void;
}

// 缓存和请求管理
const deduplicator = new RequestDeduplicator();

export function currentMemoryScopeKey(roleId: number): string {
  const accountId = useAuthStore.getState().user?.user_id || "";
  const lineageId = useChatStore.getState().conversationScopeByRoleId[roleId]?.lineageId || "";
  return `${dashboardCacheKey(roleId)}:memory:${encodeURIComponent(JSON.stringify([accountId, lineageId]))}`;
}

function replaceMemoryRecord(state: MemoryState, id: number, updated: MemoryRecord) {
  const replace = (items: MemoryRecord[]) =>
    items.map((item) => (item.id === id ? { ...item, ...updated } : item));
  return {
    shortTerm: replace(state.shortTerm),
    longTerm: replace(state.longTerm),
    diary: replace(state.diary),
    dashboard: state.dashboard
      ? {
          ...state.dashboard,
          short_term: replace(state.dashboard.short_term),
          long_term: replace(state.dashboard.long_term),
          diary: replace(state.dashboard.diary),
        }
      : null,
  };
}

function pageDataProbe(stage: string, roleId: number) {
  if (!import.meta.env.DEV) return;
  console.debug(`[t2-page-data] ${JSON.stringify({ page: "memory", role_id: roleId, stage })}`);
}

export const useMemoryStore = create<MemoryState>()(
  devtools(
    (set, get) => ({
      // 初始状态
      dashboard: null,
      shortTerm: [],
      longTerm: [],
      diary: [],
      loadedRoleId: null,
      requestedRoleId: null,
      loadedScopeKey: null,
      requestedScopeKey: null,
      loading: false,
      refreshing: false,
      syncing: false,
      error: null,
      notice: "",
      // 加载记忆面板
      loadDashboard: async (roleId: number, preserveNotice = false) => {
        const cacheKey = currentMemoryScopeKey(roleId);
        const sameLoadedScope = get().loadedScopeKey === cacheKey;
        
        // 检查缓存
        const cached = dashboardCache.get<MemoryDashboard>(cacheKey);
        if (cached) {
          set({
            dashboard: cached,
            shortTerm: cached.short_term || [],
            longTerm: cached.long_term || [],
            diary: cached.diary || [],
            loadedRoleId: roleId,
            requestedRoleId: roleId,
            loadedScopeKey: cacheKey,
            requestedScopeKey: cacheKey,
            loading: false,
            refreshing: false,
            error: null,
            ...(preserveNotice && sameLoadedScope ? {} : { notice: "" }),
          });
          pageDataProbe("ready", roleId);
          return;
        }

        // 请求去重
        const controller = deduplicator.create(cacheKey);
        const loadStart = resolvePageLoadStart(sameLoadedScope ? get().loadedRoleId : null, roleId);

        set({
          requestedRoleId: roleId,
          requestedScopeKey: cacheKey,
          loading: loadStart.loading,
          refreshing: loadStart.refreshing,
          error: null,
          ...(loadStart.clearExisting
            ? { dashboard: null, shortTerm: [], longTerm: [], diary: [], loadedRoleId: null, loadedScopeKey: null, syncing: false }
            : {}),
          ...(preserveNotice && sameLoadedScope ? {} : { notice: "" }),
        });
        pageDataProbe(loadStart.loading ? "initial-loading" : "refreshing", roleId);

        try {
          const data = await memoryApi.fetchDashboard(roleId);

          if (controller.signal.aborted || get().requestedScopeKey !== cacheKey || currentMemoryScopeKey(roleId) !== cacheKey) return;

          // 缓存结果
          dashboardCache.set(cacheKey, data, DASHBOARD_CACHE_TTL_MS);

          set({
            dashboard: data,
            shortTerm: data.short_term || [],
            longTerm: data.long_term || [],
            diary: data.diary || [],
            loadedRoleId: roleId,
            loadedScopeKey: cacheKey,
            loading: false,
            refreshing: false,
          });
          pageDataProbe("ready", roleId);
        } catch (err) {
          if (controller.signal.aborted || get().requestedScopeKey !== cacheKey || currentMemoryScopeKey(roleId) !== cacheKey) return;

          set({
            error: {
              message: errorUserMessage(err, "记忆面板加载失败"),
              timestamp: Date.now(),
            },
            loading: false,
            refreshing: false,
          });
          pageDataProbe("failed", roleId);
        } finally {
          deduplicator.release(cacheKey, controller);
        }
      },

      // 整理记忆
      syncMemory: async (roleId: number, companionName: string, force = true) => {
        const scopeKey = currentMemoryScopeKey(roleId);
        const isCurrentScope = () => get().requestedScopeKey === scopeKey && currentMemoryScopeKey(roleId) === scopeKey;
        set({ syncing: true, error: null });

        try {
          const result = await memoryApi.sync(roleId, companionName, force);
          if (!isCurrentScope()) return;
          
          set({
            notice: `已整理 ${result.processed} 条历史，新增 ${result.short_term} 条短期记忆，新增 ${result.long_term} 条长期记忆。`,
            syncing: false,
          });

          // 整理后清空缓存，再拉取最新数据
          get().invalidateCache();
          await get().loadDashboard(roleId, true);
        } catch (err) {
          if (!isCurrentScope()) return;
          const userMessage = errorUserMessage(err, "记忆整理失败");
          set({
            error: {
              message: userMessage,
              timestamp: Date.now(),
            },
            notice: userMessage,
            syncing: false,
          });
        }
      },

      forgetMemory: async (id: number, roleId: number) => {
        const scopeKey = currentMemoryScopeKey(roleId);
        const isCurrentScope = () => get().requestedScopeKey === scopeKey && currentMemoryScopeKey(roleId) === scopeKey;
        try {
          const state = get();
          const memory = [...state.shortTerm, ...state.longTerm].find((item) => item.id === id);
          await memoryApi.forgetMemory(id, roleId, undefined,
            memory?.metadata?.shared === true ? memory.current_revision_id : undefined);

          // The request can outlive a role switch.  It may invalidate A's
          // cached snapshot, but it must never write or reload A into B's page.
          dashboardCache.invalidate(scopeKey);
          if (!isCurrentScope()) return;

          set((state) => {
            const shortTerm = state.shortTerm.filter((memory) => memory.id !== id);
            const longTerm = state.longTerm.filter((memory) => memory.id !== id);
            const nextDashboard = state.dashboard
              ? {
                  ...state.dashboard,
                  short_term: shortTerm,
                  long_term: longTerm,
                  stats: {
                    ...state.dashboard.stats,
                    short_term_count: shortTerm.length,
                    long_term_count: longTerm.length,
                  },
                }
              : null;
            return {
              dashboard: nextDashboard,
              shortTerm,
              longTerm,
              notice: "TA 已不会再使用这段记忆。",
            };
          });

          if (!isCurrentScope()) return;
          await get().loadDashboard(roleId, true);
        } catch (err) {
          if (isCurrentScope()) {
            set({
              error: {
                message: errorUserMessage(err, "忘记失败"),
                timestamp: Date.now(),
              },
            });
          }
          throw err;
        }
      },

      // 轻量更新记忆
      updateMemory: async (
        id: number,
        roleId: number,
        payload: { expected_revision_id?: string; summary?: string; title?: string; content?: string; tags?: string[]; importance?: number },
      ) => {
        const scopeKey = currentMemoryScopeKey(roleId);
        const isCurrentScope = () => get().requestedScopeKey === scopeKey && currentMemoryScopeKey(roleId) === scopeKey;
        try {
          const updated = await memoryApi.updateMemory(id, { role_id: roleId, ...payload });

          dashboardCache.invalidate(scopeKey);
          if (!isCurrentScope()) return;

          set((state) => {
            return {
              ...replaceMemoryRecord(state, id, updated),
              notice: "记忆已更新。",
            };
          });

          if (!isCurrentScope()) return;
          await get().loadDashboard(roleId, true);
        } catch (err) {
          if (isCurrentScope()) {
            set({
              error: {
                message: errorUserMessage(err, "更新失败"),
                timestamp: Date.now(),
              },
            });
          }
          throw err;
        }
      },

      loadMemoryProvenance: (id: number, roleId: number) => memoryApi.getMemoryProvenance(id, roleId),

      setMemoryAction: async (id: number, roleId: number, action: MemoryAction, enabled = true) => {
        const scopeKey = currentMemoryScopeKey(roleId);
        const isCurrentScope = () => get().requestedScopeKey === scopeKey && currentMemoryScopeKey(roleId) === scopeKey;
        try {
          const updated = await memoryApi.setMemoryAction(id, roleId, action, enabled);
          dashboardCache.invalidate(scopeKey);
          if (!isCurrentScope()) return;
          set((state) => {
            return {
              ...replaceMemoryRecord(state, id, updated),
              notice: action === "mark_important"
                ? (enabled ? "已标记为重要事实。" : "已取消重要事实标记。")
                : action === "prohibit_proactive"
                  ? (enabled ? "这段记忆不会再用于主动联系。" : "这段记忆可以再次用于主动联系。")
                  : action === "mark_incorrect"
                    ? (enabled
                      ? "已标记为不正确，TA 不会再将其用于模型、主动联系或向量召回。"
                      : "已撤销不正确标记。")
                    : (enabled
                      ? "已暂停使用这条记忆；原记录保留在历史记录中，可撤销暂停。"
                      : "已撤销暂停使用；记忆是否可用仍取决于保留期和来源状态。"),
            };
          });
          if (!isCurrentScope()) return;
          await get().loadDashboard(roleId, true);
          return isCurrentScope() ? updated : undefined;
        } catch (err) {
          if (isCurrentScope()) {
            set({
              error: {
                message: errorUserMessage(err, "记忆使用范围更新失败"),
                timestamp: Date.now(),
              },
            });
          }
          throw err;
        }
      },

      // 清除错误
      clearError: () => set({ error: null }),

      // 清除通知
      clearNotice: () => set({ notice: "" }),

      // 使缓存失效
      invalidateCache: () => {
        dashboardCache.invalidate(/^dashboard:/);
      },
    }),
    { name: "memory-store" }
  )
);

// 导出选择器
export const selectDashboard = (state: MemoryState) => state.dashboard;
export const selectShortTerm = (state: MemoryState) => state.shortTerm;
export const selectLongTerm = (state: MemoryState) => state.longTerm;
export const selectMemoryLoading = (state: MemoryState) => state.loading;
