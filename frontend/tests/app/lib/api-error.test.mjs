import assert from "node:assert/strict";
import test from "node:test";

import {
  ApiError,
  errorUserMessage,
  isApiError,
  makeApiErrorFromPayload,
} from "../../../app/lib/api-error.ts";

test("makeApiErrorFromPayload prefers local message by error code", () => {
  const error = makeApiErrorFromPayload(
    {
      code: 502,
      msg: "Chat Completion调用失败: Error code: 400 - raw upstream",
      data: {
        error_code: "LLM-3004",
        error_message: "后端动态文案不应优先于本地表",
      },
      trace_id: "trace-x",
    },
    502,
  );

  assert.ok(error instanceof ApiError);
  assert.equal(error.name, "ApiError");
  assert.equal(error.errorCode, "LLM-3004");
  assert.equal(error.httpStatus, 502);
  assert.equal(error.traceId, "trace-x");
  assert.equal(error.userMessage, "模型请求未被接受，请稍后重试或检查配置");
  assert.equal(error.message, error.userMessage);
  assert.equal(isApiError(error), true);
  assert.doesNotMatch(error.userMessage, /Error code:|Chat Completion|raw upstream/);
});

test("makeApiErrorFromPayload falls back to clean backend error_message", () => {
  const error = makeApiErrorFromPayload(
    {
      code: 499,
      msg: "Request failed",
      data: {
        error_code: "CUSTOM-0001",
        error_message: "这是一条干净文案",
      },
    },
    499,
  );

  assert.equal(error.errorCode, "CUSTOM-0001");
  assert.equal(error.userMessage, "这是一条干净文案");
});

test("makeApiErrorFromPayload scrubs raw fallback messages", () => {
  const error = makeApiErrorFromPayload(
    {
      code: 500,
      msg: "ValueError: Error code: 400 - {'error': 'raw'}",
      data: null,
    },
    500,
  );

  assert.equal(error.errorCode, "HTTP-500");
  assert.equal(error.userMessage, "操作失败，请稍后重试");
});

test("errorUserMessage consumes ApiError before generic Error.message", () => {
  const apiError = new ApiError({
    errorCode: "LLM-3003",
    httpStatus: 401,
    userMessage: "AI 服务的 API key 看起来失效了，请到设置里检查",
  });

  assert.equal(errorUserMessage(apiError, "调用失败"), "AI 服务的 API key 看起来失效了，请到设置里检查");
  assert.equal(errorUserMessage(new Error("普通错误"), "兜底"), "普通错误");
  assert.equal(errorUserMessage("bad", "兜底"), "兜底");
});


test("changed deletion scope shows its safe specific message", () => {
  const error = makeApiErrorFromPayload({code: 409, data: {error_code: "MODEL-2102", error_message: "操作发生冲突，请刷新后重试"}}, 409);
  assert.equal(errorUserMessage(error), "删除影响已变化，请核对刷新后的信息再确认");
  assert.equal(error.httpStatus, 409);
});
