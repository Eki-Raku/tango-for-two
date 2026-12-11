import { isApiError } from "~/lib/api-error";
import { formatDiagnosticDetail } from "~/lib/error-details-preference";
import { lookupUserMessage } from "~/lib/error-messages";
import { FIELD_LABELS, WORKSHOP_ERROR_MESSAGES } from "./constants";
import type { WorkshopErrEnvelope } from "./types";

export type ResolvedError = { code: string; message: string; detail?: string };

const UNKNOWN: ResolvedError = {
  code: "WS-9999",
  message: WORKSHOP_ERROR_MESSAGES["WS-9999"],
};

function isErrEnvelope(value: unknown): value is WorkshopErrEnvelope {
  return Boolean(
    value &&
    typeof value === "object" &&
    ((value as { status?: unknown }).status === undefined ||
      (value as { status?: unknown }).status === "error") &&
    typeof (value as { error_code?: unknown }).error_code === "string",
  );
}

function envelopeDiagnosticDetail(input: WorkshopErrEnvelope): string | undefined {
  const raw = input as WorkshopErrEnvelope & {
    error_detail?: unknown;
    diagnostic?: {
      stage?: string | null;
      http_status?: number | null;
      provider_error_code?: string | null;
      parse_reason?: string | null;
      model_name?: string | null;
    } | null;
  };
  if (typeof raw.error_detail === "string" && raw.error_detail.trim()) {
    return raw.error_detail.trim();
  }
  return formatDiagnosticDetail({
    errorCode: input.error_code,
    httpStatus: raw.diagnostic?.http_status,
    stage: raw.diagnostic?.stage,
    providerErrorCode: raw.diagnostic?.provider_error_code,
    parseReason: raw.diagnostic?.parse_reason,
    modelName: raw.diagnostic?.model_name,
  }) ?? undefined;
}

export function canSkipWorkshopSearch(error: ResolvedError | null): boolean {
  return error?.code === "WS-2003" || error?.code === "WS-3001"
    || error?.code === "WS-3006" || error?.code === "WS-3007";
}

export function resolveWorkshopError(input: unknown, singleField = false): ResolvedError {
  const code = isErrEnvelope(input) ? input.error_code : isApiError(input) ? input.errorCode : "";
  const detail = isErrEnvelope(input)
    ? envelopeDiagnosticDetail(input)
    : isApiError(input)
      ? input.diagnosticDetail
      : undefined;
  const attach = (resolved: ResolvedError): ResolvedError => (detail ? { ...resolved, detail } : resolved);

  if (code === "LLM-2006") return attach({ code, message: lookupUserMessage(code) || UNKNOWN.message });
  if (code === "WS-3004" || code === "WS-3008" || code === "WS-3009" || code === "WS-3010" || code === "WS-3012") {
    return attach({ code, message: WORKSHOP_ERROR_MESSAGES[code] });
  }
  if (code === "WS-3007") return attach({ code, message: singleField
    ? "联网检索失败"
    : WORKSHOP_ERROR_MESSAGES[code] });
  if (code === "WS-3001") return attach({ code, message: singleField
    ? "未找到角色资料"
    : WORKSHOP_ERROR_MESSAGES[code] });
  if (singleField && code === "WS-3006") return attach({ code,
    message: "检索受限，可手动填写" });
  if (code === "ROLE-4002") return attach({ code,
    message: `${lookupUserMessage(code)}。可选“暂不生成”后创建角色。` });
  if (isErrEnvelope(input)) {
    const code = input.error_code;
    const fallback = WORKSHOP_ERROR_MESSAGES[code];
    if (["WS-3002", "WS-3003", "WS-3004"].includes(code) ||
        (code === "WS-3005" && input.error_message?.includes("AI 想到"))) {
      return attach({ code, message: fallback });
    }
    if (code === "WS-3005" && input.error_message?.startsWith("AI 在以下字段产出不足，已补占位条：")) {
      const fields = input.error_message.slice("AI 在以下字段产出不足，已补占位条：".length).split(", ");
      const names = fields.map(field => FIELD_LABELS[field as keyof typeof FIELD_LABELS]?.title || field);
      return attach({ code, message: `未生成：${names.join("、")}` });
    }
    const message = (input.error_message && input.error_message.trim()) || fallback || UNKNOWN.message;
    return attach({ code, message });
  }
  if (isApiError(input)) {
    return attach({ code: input.errorCode, message: input.userMessage });
  }
  return UNKNOWN;
}
