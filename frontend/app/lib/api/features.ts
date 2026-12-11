import { request } from "./core";

export const featuresApi = {
  availability(backendPath?: string) {
    return request<{ schema_version: number; features: Record<string, boolean> }>(
      "/features/availability",
      { method: "GET", backendPath },
    );
  },
};
