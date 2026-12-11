// 统一导出所有 stores

export { useChatStore, selectMessages, selectIsSending, selectIsAwaitingHumanizedReply, selectPendingReplyJobIds, selectIsRoleTyping, selectRolePresence, selectIsBooting, selectChatRefreshing, selectHasMore, selectChatError } from "./chatStore";
export { useMemoryStore, selectDashboard, selectShortTerm, selectLongTerm, selectMemoryLoading } from "./memoryStore";
export { useRoleStore, selectRoles, selectCurrentRole, selectRoleLoading, selectRoleRefreshing, selectRoleSaving, EVENT_TYPES, BASE_DIMENSIONS, DELTA_DIMENSIONS } from "./roleStore";
export type { EventType } from "./roleStore";
export { useDiaryStore, selectSelectedDate, selectDiaryLoading } from "./diaryStore";
export { useAuthStore, selectAuthUser, selectIsAuthenticated, selectAuthHydrated, selectAuthStatus } from "./authStore";
export { CacheManager, RequestDeduplicator, OptimisticUpdateManager } from "./utils";
export type { StoreError, CacheEntry, RequestStatus } from "./utils";
