import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthStore } from "~/stores/authStore";
import { useChatStore } from "~/stores/chatStore";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";

import {
  memoryApi,
  relationshipApi,
} from "~/lib/api";
import {
  continuityScopeKey,
  resolveContinuityResults,
  type ContinuitySnapshot,
} from "./relationshipContinuityModel";

type ContinuityState = ContinuitySnapshot & {
  scopeKey: string;
  loading: boolean;
  relationshipFailed: boolean;
  dashboardFailed: boolean;
};

type RelationshipContinuityState = ContinuityState & {
  refresh: () => void;
};

type UseRelationshipContinuityOptions = {
  enabled: boolean;
  accountId: string | number;
  roleId: number;
  backendPath?: string;
};

const continuityCache = new Map<string, ContinuitySnapshot>();
const MAX_CACHED_SCOPES = 24;

const emptyState: ContinuityState = {
  scopeKey: "",
  relationship: null,
  dashboard: null,
  loading: false,
  relationshipFailed: false,
  dashboardFailed: false,
};

function rememberSnapshot(scopeKey: string, snapshot: ContinuitySnapshot): void {
  continuityCache.delete(scopeKey);
  continuityCache.set(scopeKey, snapshot);
  if (continuityCache.size <= MAX_CACHED_SCOPES) return;
  const oldestScope = continuityCache.keys().next().value;
  if (oldestScope) continuityCache.delete(oldestScope);
}

export function useRelationshipContinuity({
  enabled,
  accountId,
  roleId,
  backendPath,
}: UseRelationshipContinuityOptions): RelationshipContinuityState {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const world = useChatStore(state => state.conversationScopeByRoleId[roleId]);
  const baseScopeKey = continuityScopeKey({ enabled, accountId, roleId, backendPath });
  const scopeKey = baseScopeKey
    ? JSON.stringify([baseScopeKey, sessionId, world?.chapterId, world?.lineageId]) : "";
  const requestIdRef = useRef(0);
  const [state, setState] = useState<ContinuityState>(emptyState);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const refresh = useCallback(() => {
    if (scopeKey) setRefreshVersion((current) => current + 1);
  }, [scopeKey]);

  useEffect(() => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;

    if (!scopeKey) {
      setState(emptyState);
      return;
    }

    const cached = continuityCache.get(scopeKey);
    setState((current) => {
      if (current.scopeKey === scopeKey) {
        return {
          ...current,
          loading: !current.relationship && !current.dashboard,
          relationshipFailed: false,
          dashboardFailed: false,
        };
      }
      return {
        scopeKey,
        relationship: cached?.relationship ?? null,
        dashboard: cached?.dashboard ?? null,
        loading: !cached,
        relationshipFailed: false,
        dashboardFailed: false,
      };
    });

    void (async () => {
      const [relationshipResult, dashboardResult] = await Promise.allSettled([
        relationshipApi.fetchPolicy(roleId, backendPath),
        memoryApi.fetchDashboard(roleId, backendPath),
      ]);
      if (requestIdRef.current !== requestId) return;

      const {
        snapshot: { relationship, dashboard },
        relationshipFailed,
        dashboardFailed,
      } = resolveContinuityResults(continuityCache.get(scopeKey), relationshipResult, dashboardResult);

      if (relationship || dashboard) {
        rememberSnapshot(scopeKey, { relationship, dashboard });
      }
      setState({
        scopeKey,
        relationship,
        dashboard,
        loading: false,
        relationshipFailed,
        dashboardFailed,
      });
    })();

    return () => {
      if (requestIdRef.current === requestId) requestIdRef.current += 1;
    };
  }, [backendPath, refreshVersion, roleId, scopeKey]);

  if (!scopeKey) return { ...emptyState, refresh };
  if (state.scopeKey === scopeKey) return { ...state, refresh };

  const cached = continuityCache.get(scopeKey);
  return {
    scopeKey,
    relationship: cached?.relationship ?? null,
    dashboard: cached?.dashboard ?? null,
    loading: !cached,
    relationshipFailed: false,
    dashboardFailed: false,
    refresh,
  };
}
