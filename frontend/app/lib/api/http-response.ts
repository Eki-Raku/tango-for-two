import { z } from "zod";
import { syncBusinessClock } from "~/lib/business-clock";
import { ApiError, makeNetworkError } from "~/lib/api-error";
import { workshopRequestFailure } from "~/lib/workshop-request-failure";
import { httpTransport } from "./transport";

export const BACKEND_CONNECTION_ERROR_MESSAGE = "无法连接后端服务，请检查连接地址或稍后重试";

const envelopeSchema = z.object({
  code: z.number().int().min(100).max(599),
  data: z.unknown().optional(),
  msg: z.unknown().optional(),
  trace_id: z.string().nullable().optional(),
});

export type ApiResponse = z.infer<typeof envelopeSchema>;
type HttpResponseMode = "json" | "upload" | "workshop";

export function parseApiResponse(value: unknown): ApiResponse | undefined {
  const parsed = envelopeSchema.safeParse(value);
  if (!parsed.success || (parsed.data.code === 200 && parsed.data.data === undefined)) return undefined;
  return parsed.data;
}

function transportFailure(path: string, mode: HttpResponseMode, timedOut = false) {
  if (mode === "workshop") return workshopRequestFailure(path, "transport");
  return makeNetworkError(timedOut ? "请求超时，请稍后重试" : BACKEND_CONNECTION_ERROR_MESSAGE);
}

function responseFailure(path: string, mode: HttpResponseMode, response: Response) {
  if (mode === "workshop") {
    return workshopRequestFailure(path, "response", response.status, response.headers.get("X-Trace-Id") || undefined);
  }
  if (mode === "upload") {
    return new ApiError({ errorCode: `HTTP-${response.status}`, httpStatus: response.status,
      userMessage: response.ok ? "上传服务返回了异常结果，请稍后重试" : `上传暂未完成（${response.status}），请稍后重试` });
  }
  return makeNetworkError(BACKEND_CONNECTION_ERROR_MESSAGE);
}

export async function readHttpResponse(options: {
  path: string;
  url: string;
  init: RequestInit;
  mode: HttpResponseMode;
  refreshClock: boolean;
  verifySession: () => void;
  retryRead?: boolean;
}): Promise<{ response: Response; payload: ApiResponse }> {
  const { path, url, init, mode, refreshClock, verifySession, retryRead } = options;
  const upstreamSignal = init.signal;
  upstreamSignal?.throwIfAborted();
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(upstreamSignal?.reason);
  upstreamSignal?.addEventListener("abort", forwardAbort, { once: true });
  const deadline = new DOMException("HTTP request timed out", "TimeoutError");
  const timeout = setTimeout(() => controller.abort(deadline), mode === "upload" ? 60_000 : retryRead ? 15_000 : 30_000);
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  try {
    for (let attempt = 0; ; attempt++) {
      controller.signal.throwIfAborted();
      verifySession();
      let response: Response;
      try {
        response = await Promise.race([httpTransport.request(url, { ...init, signal: controller.signal }), cancelled]);
      } catch {
        controller.signal.throwIfAborted();
        if (retryRead && attempt === 0) continue;
        throw transportFailure(path, mode);
      }
      verifySession();
      if (retryRead && attempt === 0 && [408, 502, 503, 504].includes(response.status)) {
        void response.body?.cancel().catch(() => undefined);
        continue;
      }
      if (refreshClock) syncBusinessClock(response);
      if (mode === "upload" && response.status === 413) {
        throw new ApiError({ errorCode: "HTTP-413", httpStatus: 413, userMessage: "图片超过上传大小限制，请压缩后重试" });
      }
      const body = await Promise.race([response.json(), cancelled]).catch(() => undefined);
      controller.signal.throwIfAborted();
      verifySession();
      const payload = parseApiResponse(body);
      if (payload) return { response, payload };
      if (response.status === 401 || response.status === 403) {
        return { response, payload: { code: response.status, msg: "", data: null } };
      }
      throw responseFailure(path, mode, response);
    }
  } catch (error) {
    upstreamSignal?.throwIfAborted();
    if (error === deadline) throw transportFailure(path, mode, true);
    throw error;
  } finally {
    clearTimeout(timeout);
    upstreamSignal?.removeEventListener("abort", forwardAbort);
  }
}
