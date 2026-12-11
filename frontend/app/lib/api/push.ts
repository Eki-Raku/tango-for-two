import { request } from "./core";

export type WebPushConfig = { enabled: boolean; public_key: string | null };

/** 浏览器 PushSubscription.toJSON() 中服务端接受的部分。 */
export type WebPushSubscriptionPayload = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
};

export const pushApi = {
  config(backendPath?: string) {
    return request<WebPushConfig>("/push/config", { method: "GET", backendPath });
  },
  saveSubscription(subscription: WebPushSubscriptionPayload, backendPath?: string, expectedSessionId?: string) {
    return request<{ ok: boolean }>("/push/subscription", { method: "PUT", backendPath, body: subscription, expectedSessionId });
  },
  deleteSubscription(backendPath?: string, expectedSessionId?: string) {
    return request<{ ok: boolean }>("/push/subscription", { method: "DELETE", backendPath, expectedSessionId });
  },
};
