import assert from "node:assert/strict";
import test from "node:test";

import {
  errorDiagnosticDetail,
  makeApiErrorFromPayload,
} from "../../../app/lib/api-error.ts";
import {
  formatDiagnosticDetail,
  readShowErrorDetails,
  sanitizeDiagnosticToken,
  writeShowErrorDetails,
} from "../../../app/lib/error-details-preference.ts";
import { describeWorkshopFailure } from "../../../app/features/role-workshop/taskRecovery.ts";

test("show-error-details preference defaults to false and toggles cleanly", () => {
  const store = new Map();
  const originalWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
      removeItem: (key) => { store.delete(key); },
    },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  try {
    assert.equal(readShowErrorDetails(), false);
    writeShowErrorDetails(true);
    assert.equal(store.get("t2_show_error_details"), "true");
    assert.equal(readShowErrorDetails(), true);
    writeShowErrorDetails(false);
    assert.equal(store.get("t2_show_error_details"), "false");
    assert.equal(readShowErrorDetails(), false);
  } finally {
    globalThis.window = originalWindow;
  }
});

test("sanitizeDiagnosticToken rejects prose, secrets, URLs and control chars", () => {
  assert.equal(sanitizeDiagnosticToken("WS-3012"), "WS-3012");
  assert.equal(sanitizeDiagnosticToken("AllocationQuota.FreeTierOnly"), "AllocationQuota.FreeTierOnly");
  assert.equal(sanitizeDiagnosticToken("gemini-4-hydrogen"), "gemini-4-hydrogen");
  assert.equal(sanitizeDiagnosticToken("sk-secret-value-123"), null);
  assert.equal(sanitizeDiagnosticToken("Bearer abc.def"), null);
  assert.equal(sanitizeDiagnosticToken("invalid json prose with spaces"), null);
  assert.equal(sanitizeDiagnosticToken("https://example.com/secret"), null);
  assert.equal(sanitizeDiagnosticToken(""), null);
});

test("formatDiagnosticDetail composes allowlisted structured diagnostic string", () => {
  assert.equal(
    formatDiagnosticDetail({
      errorCode: "WS-3011",
      stage: "provider_model_not_found",
      httpStatus: 503,
      providerErrorCode: "model_not_found",
      modelName: "gemini-4-hydrogen",
      requestId: "req-12345",
      traceId: "trace-abc",
    }),
    "[WS-3011] · HTTP 503 · stage=provider_model_not_found · provider=model_not_found · model=gemini-4-hydrogen · req=req-12345 · trace=trace-abc",
  );
  assert.equal(
    formatDiagnosticDetail({
      errorCode: "WS-3012",
      parseReason: "invalid_json",
      providerErrorCode: "raw upstream prose with spaces",
      modelName: "sk-12345",
    }),
    "[WS-3012] · parse=invalid_json",
  );
});

test("ApiError preserves userMessage in message and builds safe diagnosticDetail", () => {
  const err = makeApiErrorFromPayload(
    {
      code: 503,
      msg: "raw vendor body sk-secret",
      data: { error_code: "LLM-3004", error_message: "上游不可用" },
      trace_id: "trace-998",
    },
    503,
  );
  assert.equal(err.message, err.userMessage);
  assert.equal(errorDiagnosticDetail(err), "[LLM-3004] · HTTP 503 · trace=trace-998");
  assert.doesNotMatch(errorDiagnosticDetail(err), /sk-secret|raw vendor/);
});

test("describeWorkshopFailure maps structured stages to accurate titles and details", () => {
  const modelMissing = describeWorkshopFailure({
    label: "背景故事",
    error_code: "WS-3011",
    official: true,
    request_id: "req-01",
    receipt: {
      stage: "provider_model_not_found",
      http_status: 503,
      settled_credits: "0",
      provider_error_code: "model_not_found",
      model_name: "gemini-4-hydrogen",
    },
  });
  assert.equal(modelMissing.reason, "配置的模型不可用或已下线，请联系管理员核对模型配置。");
  assert.match(modelMissing.detail ?? "", /\[WS-3011\].*HTTP 503.*stage=provider_model_not_found.*provider=model_not_found/);

  const parseFailed = describeWorkshopFailure({
    label: "背景故事",
    error_code: "WS-3012",
    official: true,
    request_id: null,
    parse_reason: "invalid_json",
    receipt: {
      stage: "result_returned",
      http_status: 200,
      settled_credits: "0.02",
      model_name: "gemini-4-hydrogen",
    },
  });
  assert.equal(parseFailed.reason, "模型已返回，但输出格式不符合要求，本机未保存可用候选。");
  assert.equal(parseFailed.detail, "[WS-3012] · HTTP 200 · stage=result_returned · parse=invalid_json · model=gemini-4-hydrogen");
});
