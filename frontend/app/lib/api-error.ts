import { formatDiagnosticDetail } from "~/lib/error-details-preference";
import { lookupUserMessage } from "~/lib/error-messages";

export type ErrorEnvelopeData = {
  error_code?: unknown;
  error_message?: unknown;
  error_detail?: unknown;
};

export type ApiEnvelope = {
  code?: number;
  msg?: unknown;
  data?: unknown;
  trace_id?: unknown;
};

const DEFAULT_USER_MESSAGE = "操作失败，请稍后重试";
const RAW_LEAK_PATTERNS = [
  /^(Failed to fetch|Load failed|NetworkError|asset .*|avatar .*failed.*)$/i,
  /Error code:\s*\d+/i,
  /Traceback \(most recent call last\)/i,
  /\b(ValueError|RuntimeError|KeyError|TypeError|AttributeError|Exception):/i,
  /\b(openai|httpx|sqlalchemy|redis\.exceptions)\./i,
  /api\.openai\.com|chat\/completions/i,
];

export class ApiError extends Error {
  readonly errorCode: string;
  readonly httpStatus: number;
  readonly traceId?: string;
  readonly userMessage: string;
  readonly diagnosticDetail?: string;

  constructor(opts: { errorCode: string; httpStatus: number; traceId?: string; userMessage: string; diagnosticDetail?: string }) {
    super(opts.userMessage);
    this.name = "ApiError";
    this.errorCode = opts.errorCode;
    this.httpStatus = opts.httpStatus;
    this.traceId = opts.traceId;
    this.userMessage = opts.userMessage;
    this.diagnosticDetail = opts.diagnosticDetail ?? formatDiagnosticDetail({
      errorCode: opts.errorCode,
      httpStatus: opts.httpStatus,
      traceId: opts.traceId,
    }) ?? undefined;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError || Boolean(
    error &&
      typeof error === "object" &&
      (error as { name?: unknown }).name === "ApiError" &&
      typeof (error as { userMessage?: unknown }).userMessage === "string",
  );
}

export function errorUserMessage(error: unknown, fallback = DEFAULT_USER_MESSAGE): string {
  if (isApiError(error)) return error.userMessage;
  if (error instanceof Error && error.message && !looksLikeRawLeak(error.message)) return error.message;
  return fallback;
}

/** 提取安全只读的技术诊断串（仅用于设置页开启「展开错误详情」时展示）。 */
export function errorDiagnosticDetail(error: unknown): string | undefined {
  if (isApiError(error)) return error.diagnosticDetail;
  return undefined;
}

export function makeApiErrorFromPayload(payload: ApiEnvelope, httpStatus: number): ApiError {
  const data = isRecord(payload.data) ? payload.data as ErrorEnvelopeData : {};
  const errorCode = typeof data.error_code === "string" && data.error_code.trim()
    ? data.error_code.trim()
    : `HTTP-${httpStatus}`;
  const backendMessage = typeof data.error_message === "string" && data.error_message.trim()
    ? data.error_message.trim()
    : typeof payload.msg === "string" && payload.msg.trim()
      ? payload.msg.trim()
      : "";
  const localMessage = lookupUserMessage(errorCode);
  const userMessage = sanitizeUserMessage(localMessage || backendMessage || DEFAULT_USER_MESSAGE);
  const traceId = typeof payload.trace_id === "string" && payload.trace_id.trim()
    ? payload.trace_id.trim()
    : undefined;

  return new ApiError({
    errorCode,
    httpStatus,
    traceId,
    userMessage,
  });
}

export function makeNetworkError(userMessage = lookupUserMessage("COMMON-9004") || DEFAULT_USER_MESSAGE): ApiError {
  return new ApiError({
    errorCode: "COMMON-9004",
    httpStatus: 503,
    userMessage,
  });
}

function sanitizeUserMessage(message: string): string {
  return looksLikeRawLeak(message) ? DEFAULT_USER_MESSAGE : message;
}

function looksLikeRawLeak(message: string): boolean {
  return RAW_LEAK_PATTERNS.some((pattern) => pattern.test(message));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
