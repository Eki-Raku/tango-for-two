import { request, type SessionBoundRequestOptions } from "~/lib/api/core";

export const GUIDE_STEPS = ["name", "avatar", "timezone", "role", "profile", "memories", "create"] as const;
export type GuideStep = typeof GUIDE_STEPS[number];
export type GuideState = { version: number; status: "active" | "dismissed" | "completed"; step: GuideStep; paused?: boolean };

export const guideRouteFor = (step: GuideStep) => ["name", "avatar", "timezone"].includes(step)
  ? "/profile" : step === "role" ? "/roles" : "/workshop";

export const guideApi = {
  read(backendPath: string, options: SessionBoundRequestOptions) {
    return request<GuideState>("/auth/onboarding", { backendPath, ...options });
  },
  update(patch: { step?: GuideStep; paused?: boolean; status?: "dismissed" | "completed" }, backendPath: string, options: SessionBoundRequestOptions) {
    return request<GuideState>("/auth/onboarding", { method: "PATCH", body: { version: 2, ...patch }, backendPath, ...options });
  },
};
