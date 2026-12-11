import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "t2_show_error_details";
const CHANGE_EVENT = "t2:error-details-pref-change";

/** 读取「展开错误详情」开关状态；默认关闭，界面仅展示简洁错误标题。 */
export function readShowErrorDetails(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/** 写入「展开错误详情」偏好并通知所有监听组件即时刷新。 */
export function writeShowErrorDetails(enabled: boolean): boolean {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(enabled));
    } catch {
      // 忽略私密模式或存储配额异常
    }
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: enabled }));
  }
  return enabled;
}

/** React Hook：订阅设置页「展开错误详情」开关状态。 */
export function useShowErrorDetails(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(() => readShowErrorDetails());

  useEffect(() => {
    const sync = () => setEnabled(readShowErrorDetails());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const update = useCallback((next: boolean) => {
    const saved = writeShowErrorDetails(next);
    setEnabled(saved);
  }, []);

  return [enabled, update];
}

const SAFE_TOKEN_PATTERN = /^[A-Za-z0-9._:/-]{1,96}$/;
const SECRET_OR_URL_PREFIX = /^(?:sk-|pk-|rk-|eyJ|https?:\/\/|bearer\b)/i;

/** 仅保留符合安全标识符约束的诊断字段，避免任何未受控异常原文或凭据串进入展示层。 */
export function sanitizeDiagnosticToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !SAFE_TOKEN_PATTERN.test(trimmed) || SECRET_OR_URL_PREFIX.test(trimmed)) return null;
  return trimmed;
}

export function formatDiagnosticDetail(parts: {
  errorCode?: string | null;
  httpStatus?: number | null;
  stage?: string | null;
  providerErrorCode?: string | null;
  parseReason?: string | null;
  modelName?: string | null;
  requestId?: string | null;
  traceId?: string | null;
}): string | null {
  const segments: string[] = [];
  const code = sanitizeDiagnosticToken(parts.errorCode);
  if (code) segments.push(`[${code}]`);
  if (typeof parts.httpStatus === "number" && Number.isInteger(parts.httpStatus) && parts.httpStatus >= 100 && parts.httpStatus <= 599) {
    segments.push(`HTTP ${parts.httpStatus}`);
  }
  const stage = sanitizeDiagnosticToken(parts.stage);
  if (stage) segments.push(`stage=${stage}`);
  const pcode = sanitizeDiagnosticToken(parts.providerErrorCode);
  if (pcode) segments.push(`provider=${pcode}`);
  const parseReason = sanitizeDiagnosticToken(parts.parseReason);
  if (parseReason) segments.push(`parse=${parseReason}`);
  const model = sanitizeDiagnosticToken(parts.modelName);
  if (model) segments.push(`model=${model}`);
  const reqId = sanitizeDiagnosticToken(parts.requestId);
  if (reqId) segments.push(`req=${reqId}`);
  const traceId = sanitizeDiagnosticToken(parts.traceId);
  if (traceId) segments.push(`trace=${traceId}`);
  return segments.length ? segments.join(" · ") : null;
}
