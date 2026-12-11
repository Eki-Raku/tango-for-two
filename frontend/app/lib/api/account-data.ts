import { downloadBlob } from "~/lib/download";
import { getStoredAuthTokenSnapshot, getStoredAuthTokens } from "~/lib/auth-tokens";
import { refreshAccessTokenSingleFlight } from "~/lib/auth-session";
import { getDeviceContext } from "~/lib/device-identity";
import { officialRequestOrigin } from "~/lib/official-services";
import { androidRequestCredentials, usesAndroidNativeSession } from "~/lib/android-native-session";
import { request, type SessionBoundRequestOptions } from "./core";

export type AccountDataOp = "export_data" | "delete_account";

export type AccountDataTaskStatus =
  | "previewed" | "pending" | "running" | "ready" | "downloaded"
  | "completed" | "failed" | "cancelled" | "superseded" | "expired";

export type AccountDataTask = {
  task_id: string;
  op: AccountDataOp;
  status: AccountDataTaskStatus;
  confirmed_at: number | null;
  /** 注销冷静期截止（真实 UTC 秒）。 */
  scheduled_for: number | null;
  /** 导出副本过期时间（真实 UTC 秒）。 */
  expires_at: number | null;
  can_cancel: boolean;
  can_retry: boolean;
  download_url: string | null;
  error_code: string | null;
};

export type AccountDataStatus = { account_status: string; tasks: AccountDataTask[] };

export type AccountDataPreview = AccountDataTask & {
  confirmation_token: string;
  cooling_seconds: number;
  identity_verification?: { channel: "email" | "sms"; target_masked: string; expires_in: number; cooldown_seconds: number };
};

export const accountDataApi = {
  status(backendPath?: string, scope?: SessionBoundRequestOptions) {
    return request<AccountDataStatus>("/account/data", { method: "GET", backendPath, ...scope });
  },
  preview(op: AccountDataOp, backendPath?: string, scope?: SessionBoundRequestOptions) {
    return request<AccountDataPreview>("/account/data/preview", { method: "POST", backendPath, body: { op }, ...scope });
  },
  confirm(taskId: string, token: string, backendPath?: string, scope?: SessionBoundRequestOptions, verificationCode?: string) {
    return request<AccountDataTask>(`/account/data/tasks/${encodeURIComponent(taskId)}/confirm`,
      { method: "POST", backendPath, body: { confirmation_token: token, ...(verificationCode && { verification_code: verificationCode }) }, ...scope });
  },
  cancel(taskId: string, backendPath?: string, scope?: SessionBoundRequestOptions) {
    return request<AccountDataTask>(`/account/data/tasks/${encodeURIComponent(taskId)}/cancel`,
      { method: "POST", backendPath, body: {}, ...scope });
  },
  retry(task: Pick<AccountDataTask, "task_id" | "op">, backendPath?: string, scope?: SessionBoundRequestOptions) {
    return request<AccountDataTask>(`/account/data/tasks/${encodeURIComponent(task.task_id)}/retry`,
      { method: "POST", backendPath, body: {}, nativeAccountExportRetry: task.op === "export_data", ...scope });
  },
};

/** 最近一次仍有意义的导出与注销任务；已取消、被替换和仅预览的不算。 */
export function latestAccountTasks(tasks: AccountDataTask[]) {
  const live = tasks.filter(task => !["previewed", "superseded", "cancelled"].includes(task.status));
  return {
    exportTask: live.find(task => task.op === "export_data") ?? null,
    downloadableExport: live.find(task => task.op === "export_data" && task.download_url) ?? null,
    closureTask: live.find(task => task.op === "delete_account" && ["pending", "running", "failed"].includes(task.status)) ?? null,
  };
}

/** 带本人凭据下载导出 ZIP；access token 过期时刷新一次。 */
export async function downloadAccountExport(downloadUrl: string, backendPath = "", allowAuthRetry = true, expectedSessionId = getStoredAuthTokens(backendPath).sessionId): Promise<void> {
  const isCurrentSession = () => Boolean(expectedSessionId) && getStoredAuthTokens(backendPath).sessionId === expectedSessionId;
  if (!isCurrentSession()) return;
  if (!/^\/api\/account\/data\/tasks\/[1-9]\d*\/download$/.test(downloadUrl)) {
    throw new Error("导出文件地址无效，请重新读取数据状态");
  }
  const initiatingTokens = getStoredAuthTokenSnapshot();
  const tokens = usesAndroidNativeSession() ? await androidRequestCredentials(initiatingTokens) : initiatingTokens;
  if (!isCurrentSession()) return;
  const headers: Record<string, string> = {};
  if (tokens.accessToken) headers.Authorization = `Bearer ${tokens.accessToken}`;
  const deviceId = getDeviceContext().device_id;
  if (deviceId) headers["X-T2-Device-Id"] = deviceId;
  const origin = await officialRequestOrigin(backendPath, downloadUrl);
  if (!isCurrentSession()) return;
  const response = await fetch(`${origin}${downloadUrl}`, { method: "GET", headers, cache: "no-store", redirect: "error" });
  if (!isCurrentSession()) return;
  if (response.status === 401 && allowAuthRetry && await refreshAccessTokenSingleFlight(backendPath) === "refreshed") {
    return downloadAccountExport(downloadUrl, backendPath, false, expectedSessionId);
  }
  if (!response.ok || !String(response.headers.get("Content-Type") || "").includes("zip")) {
    throw new Error(response.status === 404 ? "导出文件已过期，请重新导出" : "下载没有完成，请稍后重试");
  }
  const blob = await response.blob();
  if (!isCurrentSession()) return;
  await downloadBlob(blob, "t2-account-data.zip", isCurrentSession);
}
