import { BoundedEventIdSet } from "~/sse/eventDedup";
import { CacheManager, RequestDeduplicator } from "../utils";

export type RealtimeDedupScope = {
  events: BoundedEventIdSet;
  unread: BoundedEventIdSet;
  typing: BoundedEventIdSet;
  terminalJobs: BoundedEventIdSet;
};

export function createRealtimeDedupScope(): RealtimeDedupScope {
  return {
    events: new BoundedEventIdSet(),
    unread: new BoundedEventIdSet(),
    typing: new BoundedEventIdSet(),
    terminalJobs: new BoundedEventIdSet(),
  };
}

const defaultRealtimeScope = createRealtimeDedupScope();

export const chatStoreRuntime = {
  activeRealtimeScopeKey: "",
  cacheManager: new CacheManager(),
  deduplicator: new RequestDeduplicator(),
  defaultRealtimeScope,
  historyWriteGeneration: 0,
  reconciledHistory: null as { generation: number; latestId: number } | null,
  latestActiveReplyGenerationByRole: new Map<number, number>(),
  latestConfirmedJobByRole: new Map<number, number>(),
  latestReadCursorGenerationByRole: new Map<number, number>(),
  latestUnreadSummaryRequestGeneration: 0,
  readCursorRequestGeneration: 0,
  realtimeDedupScopes: new Map<string, RealtimeDedupScope>([["default", defaultRealtimeScope]]),
  seenEventIds: defaultRealtimeScope.events,
  seenTypingEventIds: defaultRealtimeScope.typing,
  seenUnreadEventIds: defaultRealtimeScope.unread,
  supersededRetryMessageIds: new Set<string>(),
  terminalJobIds: defaultRealtimeScope.terminalJobs,
  unreadStateRevision: 0,
  unreadSummaryRequestGeneration: 0,
};
