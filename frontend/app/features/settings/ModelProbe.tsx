import { useLayoutEffect, useRef, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { errorUserMessage } from "~/lib/api-error";
import { creditNumber } from "~/lib/usage-format";
import { useSettingsVisible, type SettingsApi } from "./useSettingsApi";

export type ModelProbeResult = { status: "success" | "unsupported" | "unknown" | "failed"; elapsed_ms: number | null; error_code: string | null; message: string };
export type ProbeState = ModelProbeResult | { status: "testing" };

export function probePresentation(result?: ProbeState) {
  if (!result) return { tone: "idle", label: "未测试" };
  if (result.status === "testing") return { tone: "testing", label: "测试中" };
  if (result.status !== "success") return { tone: "unavailable", label: { unsupported: "不支持该请求", unknown: "未知响应", failed: "失败" }[result.status] };
  const ms = result.elapsed_ms;
  if (ms === null || !Number.isFinite(ms)) return { tone: "unavailable", label: "耗时未知" };
  return { tone: ms <= 500 ? "fast" : ms <= 1000 ? "moderate" : "slow", label: ms < 1000 ? `${Math.round(ms)} ms` : `${creditNumber(String(Math.floor(ms) / 1000))} s` };
}

/** 仅在当前连接版本与账号内保留结果；迟到响应不能覆盖新配置。 */
export function useModelProbe(api: SettingsApi, path: string, scope: string, purpose?: string) {
  const [results, setResults] = useState<Record<string, ProbeState>>({});
  const requests = useRef(new Map<string, AbortController>());
  const visible = useSettingsVisible();
  useLayoutEffect(() => {
    setResults({});
    const active = requests.current;
    return () => { active.forEach(controller => controller.abort()); active.clear(); };
  }, [api.call, path, scope, purpose]);
  useLayoutEffect(() => {
    if (visible) return;
    for (const controller of requests.current.values()) controller.abort();
    requests.current.clear();
    setResults(previous => Object.fromEntries(
      Object.entries(previous).filter(([, result]) => result.status !== "testing"),
    ));
  }, [visible]);
  const run = async (model: string) => {
    model = (model ?? "").trim();
    if (!visible || !model || requests.current.has(model)) return;
    const controller = new AbortController();
    requests.current.set(model, controller);
    setResults(previous => ({ ...previous, [model]: { status: "testing" } }));
    try {
      const result = await api.call<ModelProbeResult>(path, "POST", { model_name: model, ...(purpose ? { purpose } : {}) }, controller.signal);
      if (controller.signal.aborted) return;
      setResults(previous => ({ ...previous, [model]: result }));
      if (result.status !== "success") api.notify(result.message || "测试未通过", "error");
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = errorUserMessage(error);
      setResults(previous => ({ ...previous, [model]: { status: "failed", elapsed_ms: null, error_code: null, message } }));
      api.notify(message, "error");
    } finally {
      if (requests.current.get(model) === controller) requests.current.delete(model);
    }
  };
  return { results, run };
}

export function ModelProbeControl({ result, onTest, disabled, model }: { result?: ProbeState; onTest: () => void; disabled?: boolean; model: string }) {
  const state = probePresentation(result);
  const trimmedModel = (model ?? "").trim();
  return <div className="model-probe">
    <span className="model-probe-status" data-tone={state.tone} role="status" aria-label={`${trimmedModel}：${result?.status === "success" ? "测试通过，" : ""}${state.label}`} title={result && result.status !== "testing" ? result.message : undefined}><i aria-hidden="true" />{state.label}</span>
    <T2Button variant="ghost" size="sm" title="单次模型测试，会产生用量" aria-label={`测试 ${trimmedModel || "模型"}`} disabled={disabled || !trimmedModel || result?.status === "testing"} onClick={onTest}>测试</T2Button>
  </div>;
}

export function PrivateModelProbe({ api, connectionId, revision, model, purpose }: { api: SettingsApi; connectionId: number; revision?: number; model: string; purpose?: string }) {
  const normalized = (model ?? "").trim();
  const probe = useModelProbe(api, `/my/models/connections/${connectionId}/test`, `${revision ?? ""}:${normalized}`, purpose);
  return <ModelProbeControl model={normalized} result={probe.results[normalized]} onTest={() => void probe.run(normalized)} disabled={api.busy} />;
}
