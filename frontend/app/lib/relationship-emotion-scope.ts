export type RelationshipEmotionState = {
  scopeKey: string;
  valence: number;
  trust: number;
};

type RelationshipEmotionScope = {
  remoteReady: boolean;
  backendPath?: string | null;
  accountId?: string | null;
  roleId?: number | null;
};

export function buildRelationshipEmotionScopeKey({
  remoteReady,
  backendPath,
  accountId,
  roleId,
}: RelationshipEmotionScope): string {
  if (!remoteReady || !backendPath || !accountId || !roleId) return "";
  return JSON.stringify([backendPath, accountId, roleId]);
}

export function neutralRelationshipEmotion(scopeKey = ""): RelationshipEmotionState {
  return { scopeKey, valence: 0, trust: 0.5 };
}

export function createRelationshipEmotionRequestGate() {
  let latestRequestId = 0;
  return {
    begin(): number {
      latestRequestId += 1;
      return latestRequestId;
    },
    isLatest(requestId: number): boolean {
      return requestId === latestRequestId;
    },
  };
}

export function selectRelationshipEmotionForScope(
  state: RelationshipEmotionState,
  scopeKey: string,
): RelationshipEmotionState {
  return scopeKey && state.scopeKey === scopeKey
    ? state
    : neutralRelationshipEmotion(scopeKey);
}
