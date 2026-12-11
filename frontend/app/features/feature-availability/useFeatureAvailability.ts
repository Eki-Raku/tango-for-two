import { useEffect, useState } from "react";

import { featuresApi } from "~/lib/api/features";
import { getStoredAuthTokens } from "~/lib/auth-tokens";
import { subscribeVisibleResume } from "~/lib/visible-resume";
import {
  DEFAULT_FEATURE_AVAILABILITY,
  normalizeFeatureAvailability,
  type FeatureAvailability,
} from "./featureAvailability";


const resolvedCache = new Map<string, FeatureAvailability>();
const requestCache = new Map<string, Promise<FeatureAvailability>>();

function availabilityScopeKey(backendPath: string): string {
  const sessionId = getStoredAuthTokens(backendPath).sessionId || "anonymous";
  return `${backendPath}::${sessionId}`;
}

function loadAvailability(backendPath: string): Promise<FeatureAvailability> {
  const key = availabilityScopeKey(backendPath);
  const cached = resolvedCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = requestCache.get(key);
  if (existing) return existing;
  const request = featuresApi.availability(backendPath)
    .then(payload => {
      const features = normalizeFeatureAvailability(payload);
      if (features === DEFAULT_FEATURE_AVAILABILITY) throw new Error("能力配置格式无效");
      resolvedCache.set(key, features);
      return features;
    })
    .finally(() => { requestCache.delete(key); });
  requestCache.set(key, request);
  return request;
}

export function useFeatureAvailability({
  backendPath,
  enabled,
}: {
  backendPath: string;
  enabled: boolean;
}): FeatureAvailability {
  const scopeKey = backendPath ? availabilityScopeKey(backendPath) : "";
  const [snapshot, setSnapshot] = useState<{ scope: string; features: FeatureAvailability } | null>(null);

  useEffect(() => {
    if (!enabled || !backendPath) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    const retry = () => {
      clearTimeout(timer);
      if (cancelled || document.visibilityState === "hidden") return;
      void loadAvailability(backendPath).then(features => {
        if (!cancelled) setSnapshot({ scope: scopeKey, features });
      }).catch(() => {
        if (cancelled) return;
        clearTimeout(timer);
        timer = setTimeout(retry, delay);
        delay = Math.min(delay * 2, 30_000);
      });
    };
    const unsubscribe = subscribeVisibleResume(retry);
    window.addEventListener("online", retry);
    retry();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsubscribe();
      window.removeEventListener("online", retry);
    };
  }, [backendPath, enabled, scopeKey]);

  if (!enabled || !scopeKey) return DEFAULT_FEATURE_AVAILABILITY;
  return snapshot?.scope === scopeKey ? snapshot.features : resolvedCache.get(scopeKey) ?? DEFAULT_FEATURE_AVAILABILITY;
}
