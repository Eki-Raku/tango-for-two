import { ApiError } from "~/lib/api-error";

type WorkshopRequestStage = "transport" | "response" | "authentication";

class WorkshopRequestError extends ApiError {
  readonly requestStage: WorkshopRequestStage;

  constructor(stage: WorkshopRequestStage, message: string, status?: number, traceId?: string) {
    super({ errorCode: "COMMON-9004", httpStatus: status ?? 503, traceId, userMessage: message });
    this.requestStage = stage;
  }
}

export function workshopRequestFailure(
  path: string,
  stage: WorkshopRequestStage,
  status?: number,
  traceId?: string,
): ApiError {
  const starting = /^\/character\/workshop\/(?:profile|memory)-candidates\/start$/.test(path);
  let message = stage === "response"
    ? "未能读取服务响应，请稍后重试"
    : "无法连接后端服务，请检查连接地址或稍后重试";
  if (starting) {
    message = stage === "response" ? "未能读取生成任务的回执。" : "未能确认生成任务是否已提交。";
    message += "请先在“任务”中核对，避免重复生成。";
  }
  if (stage === "authentication") message = "登录状态暂时无法确认，输入已保留，请稍后重试。";
  console.warn("[t2-api] workshop request failed", {
    path, stage, status: status ?? null, traceId: traceId ?? null,
  });
  return new WorkshopRequestError(stage, message, status, traceId);
}
