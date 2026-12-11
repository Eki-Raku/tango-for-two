export type PendingReadCursor = {
  roleId: number;
  chapterId: number | undefined;
  latestHistoryId: number;
};

export type ActiveReadScope = {
  roleId: number;
  chapterId: number | undefined;
};

function alignCursorToScope(
  cursor: PendingReadCursor | null,
  activeScope: ActiveReadScope,
): PendingReadCursor | null {
  if (!cursor || cursor.roleId !== activeScope.roleId || cursor.latestHistoryId <= 0) return null;
  if (cursor.chapterId && activeScope.chapterId && cursor.chapterId !== activeScope.chapterId) return null;
  return {
    ...cursor,
    chapterId: cursor.chapterId || activeScope.chapterId,
  };
}

export function mergePendingReadCursor(
  current: PendingReadCursor | null,
  candidate: PendingReadCursor | null,
  activeScope: ActiveReadScope,
): PendingReadCursor | null {
  const scopedCurrent = alignCursorToScope(current, activeScope);
  const scopedCandidate = alignCursorToScope(candidate, activeScope);
  if (!scopedCandidate) return scopedCurrent;
  if (!scopedCurrent) return scopedCandidate;
  if (
    scopedCurrent.chapterId
    && scopedCandidate.chapterId
    && scopedCurrent.chapterId !== scopedCandidate.chapterId
  ) {
    return scopedCurrent;
  }
  if (scopedCandidate.latestHistoryId > scopedCurrent.latestHistoryId) {
    return {
      ...scopedCandidate,
      chapterId: scopedCandidate.chapterId || scopedCurrent.chapterId,
    };
  }
  return {
    ...scopedCurrent,
    chapterId: scopedCurrent.chapterId || scopedCandidate.chapterId,
  };
}

export function shouldFlushPendingReadCursor({
  pageVisible,
  isAtBottom,
}: {
  pageVisible: boolean;
  isAtBottom: boolean;
}): boolean {
  return pageVisible && isAtBottom;
}

type AssistantDeliveryCandidate = {
  messageId: string;
  source?: string;
  messageIndex: number;
  lastSeenMessageIndex: number;
  previousLatestHistoryId: number;
};

export function shouldTreatAssistantMessageAsNew({
  messageId,
  source,
  messageIndex,
  lastSeenMessageIndex,
  previousLatestHistoryId,
}: AssistantDeliveryCandidate): boolean {
  const historyId = Number(messageId);
  if (Number.isSafeInteger(historyId) && historyId > previousLatestHistoryId) return true;
  return source !== "history" && messageIndex > lastSeenMessageIndex;
}
