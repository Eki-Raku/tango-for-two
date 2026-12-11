import { T2Label } from "~/components/ui/t2-label";
import { T2Input } from "~/components/ui/t2-input";
import { T2Select } from "~/components/ui/t2-select";
import { T2Switch } from "~/components/ui/t2-switch";
import { SEARCH_ADAPTERS, THINKING_CAPABLE_PURPOSES, type PackageRoute } from "~/lib/api/access";

export function ModelRouteFields({ value, onChange, disabled, prefix, custom = false, hideModelInput = false, fallbackModel, nativeTextRoute = false, allowFallback }: { value: PackageRoute; onChange: (route: PackageRoute) => void; disabled?: boolean; prefix: string; custom?: boolean; hideModelInput?: boolean; fallbackModel?: string; nativeTextRoute?: boolean; allowFallback?: boolean }) {
  const showFallback = allowFallback ?? value.purpose !== "embedding";
  return <div className="settings-form-fields">
    {!hideModelInput && <T2Label className="settings-field" htmlFor={`${prefix}-model`}>模型名称<T2Input id={`${prefix}-model`} value={value.model_name} disabled={disabled} autoComplete="off" onChange={e => onChange({ ...value, model_name: e.target.value })} /></T2Label>}
    {(nativeTextRoute || THINKING_CAPABLE_PURPOSES.has(value.purpose)) && <div className="settings-inline-field"><T2Label htmlFor={`${prefix}-thinking`}>{nativeTextRoute ? "请求思考模式" : "思考模式"}</T2Label><T2Switch id={`${prefix}-thinking`} checked={value.thinking} disabled={disabled} onCheckedChange={thinking => onChange({ ...value, thinking })} /></div>}
    {value.purpose === "web_search" && <T2Label className="settings-field">搜索方式<T2Select aria-label="搜索方式" value={value.web_search_adapter} disabled={disabled} options={SEARCH_ADAPTERS.filter(item => item.value !== "search_api" || item.value === value.web_search_adapter)} onValueChange={web_search_adapter => onChange({ ...value, web_search_adapter })} /></T2Label>}
    {custom && showFallback && <div className="grid gap-2">
      <div className="settings-inline-field"><T2Label htmlFor={`${prefix}-fallback`}>异常时使用平台模型</T2Label><T2Switch id={`${prefix}-fallback`} checked={Boolean(value.fallback_to_platform)} disabled={disabled} onCheckedChange={fallback_to_platform => onChange({ ...value, fallback_to_platform })} /></div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1"><span className="settings-caption">平台备用模型</span><span className="min-w-0 break-words">{fallbackModel || "不可用 · 平台尚未配置此用途"}</span></div>
      <p className="settings-caption">异常时自动回退至平台模型并消耗账号额度。</p>
    </div>}
  </div>;
}
