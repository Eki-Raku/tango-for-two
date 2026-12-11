import { usePanelFade } from "~/components/transition/usePanelFade";
import { T2Tabs } from "~/components/ui/t2-tabs";
import { errorUserMessage } from "~/lib/api-error";
import { T2Label } from "~/components/ui/t2-label";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";
import { T2Select } from "~/components/ui/t2-select";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2SaveActions } from "~/components/ui/t2-save-actions";
import { useAccess } from "~/features/access/AccessProvider";
import { PersonalModelSettings } from "./PersonalModelSettings";
import { SettingsVisibility, useSettingsVisible, useSettingsPending, useSettingsApi, useSettingsResource, type SettingsApi, type SettingsNotice } from "./useSettingsApi";
import { ResourceState } from "./SettingsResourceState";
type SearchApiSettings = { provider: string; has_api_key: boolean };

export function ModelSettingsSection({ backendPath, onNotice, panel }: { backendPath: string; onNotice: SettingsNotice; panel: string; requestScope?: string }) {
  const access = useAccess();
  const api = useSettingsApi(backendPath, onNotice);
  const [, setParams] = useSearchParams();
  const visible = useSettingsVisible();
  const [visited, setVisited] = useState<string[]>([]);
  const contentRef = useRef<HTMLDivElement>(null);
  const lastPersonal = useRef("personal");
  if (panel === "personal" || panel === "connections") lastPersonal.current = panel;
  usePanelFade(contentRef, panel, ":scope > section:not([hidden])");
  useEffect(() => { if (visible) setVisited(previous => previous.includes(panel) ? previous : [...previous, panel]); }, [panel, visible]);
  const mounted = (id: string) => (visible && panel === id) || visited.includes(id);
  const navigate = (id: string) => setParams(previous => { const next = new URLSearchParams(previous); next.set("tab", "models"); next.set("panel", id); next.delete("view"); return next; }, { preventScrollReset: true });
  const openConnections = () => {
    navigate("connections");
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        document.getElementById("settings-personal-tabs-connections")?.focus();
      });
    }
  };
  const personalPanel = panel === "personal" || panel === "connections";
  const personalTabs = personalPanel || panel === "search";
  return <div ref={contentRef} className="model-settings">
    {personalTabs && <T2Tabs id="settings-personal-tabs" value={panel} options={[{ value: "personal", label: "用途配置" }, { value: "connections", label: "我的连接" }, { value: "search", label: "搜索服务", panelId: "model-search-panel" }]} aria-label="个人模型" panelId="model-personal-panel" onValueChange={navigate} />}
    {access.can("models.personal") && <section id="model-personal-panel" role="tabpanel" aria-labelledby={`settings-personal-tabs-${lastPersonal.current}`} className="soft-scrollbar" hidden={!personalPanel}><SettingsVisibility visible={personalPanel}>{(mounted("personal") || mounted("connections")) && <PersonalModelSettings api={api} panel={lastPersonal.current as "personal" | "connections"} onOpenConnections={openConnections} />}</SettingsVisibility></section>}
    {access.can("models.personal") && <section id="model-search-panel" role="tabpanel" aria-labelledby="settings-personal-tabs-search" className="gateway-panel" hidden={panel !== "search"}><SettingsVisibility visible={panel === "search"}>{mounted("search") && <SearchServiceSettings api={api} />}</SettingsVisibility></section>}
  </div>;
}

function SearchServiceSettings({ api }: { api: SettingsApi }) {
  const resource = useSettingsResource<SearchApiSettings>(api, "/my/models/search-api");
  return resource.data ? <SearchServiceEditor api={api} saved={resource.data} onSaved={resource.reload} /> : <ResourceState error={resource.error} retry={resource.reload} />;
}

function SearchServiceEditor({ api, saved, onSaved }: { api: SettingsApi; saved: SearchApiSettings; onSaved: () => void }) {
  const [provider, setProvider] = useState(saved.provider); const [key, setKey] = useState(""); const [clear, setClear] = useState(false);
  const visible = useSettingsVisible();
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ status: string; message: string } | null>(null);
  const testController = useRef<AbortController | null>(null);
  useEffect(() => {
    testController.current?.abort(); setTesting(false); setTestResult(null);
    return () => testController.current?.abort();
  }, [provider, key, clear, visible, api.scope]);
  async function testSearch() {
    if (!visible || testing || api.busy) return;
    testController.current?.abort();
    const controller = new AbortController(); testController.current = controller;
    setTesting(true); setTestResult(null);
    try {
      const result = await api.call<{ status: string; message: string }>("/my/models/search-api/test", "POST", { model: "", web_search_adapter: "search_api", search_api_provider: provider, search_api_key: key, clear_search_api_key: clear }, controller.signal);
      if (!controller.signal.aborted) setTestResult({ status: result.status, message: result.message });
    } catch (error) { if (!controller.signal.aborted) setTestResult({ status: "failed", message: errorUserMessage(error) }); }
    finally { if (!controller.signal.aborted) setTesting(false); }
  }
  const dirty = provider !== saved.provider || Boolean(key) || clear;
  useSettingsPending(dirty);
  const previousProvider = useRef(saved.provider);
  useEffect(() => {
    const before = previousProvider.current;
    if (!key && !clear) setProvider(value => value === before ? saved.provider : value);
    previousProvider.current = saved.provider;
  }, [saved.provider, key, clear]);
  return <div className="search-service-settings"><div className="gateway-body soft-scrollbar"><div className="gateway-card settings-form-fields"><div className="gateway-card-head"><span className="gateway-mode-label">{saved.has_api_key ? "密钥已配置" : "未配置密钥"}</span><T2Button variant="outline" size="sm" disabled={testing || api.busy || clear || (provider !== saved.provider && !key.trim())} onClick={() => void testSearch()}>{testing ? "测试中…" : "测试搜索服务"}</T2Button></div><div className="settings-form-grid"><T2Label className="settings-field">搜索服务<T2Select aria-label="搜索服务" value={provider} options={[{ value: "baidu", label: "百度千帆" }, { value: "brave", label: "Brave Search" }]} disabled={api.busy} onValueChange={value => { setProvider(value); setKey(""); setClear(false); }} /></T2Label><T2Label className="settings-field">API Key<T2Input type="password" autoComplete="new-password" value={key} disabled={api.busy || clear} placeholder={provider === saved.provider && saved.has_api_key ? "留空保留现有密钥" : "填写密钥"} onChange={e => setKey(e.target.value)} /></T2Label></div>{provider === saved.provider && saved.has_api_key && <T2Label className="settings-inline-field"><span>撤销现有密钥</span><T2Checkbox checked={clear} disabled={api.busy} onCheckedChange={value => { setClear(value); if (value) setKey(""); }} /></T2Label>}{testResult && <p role="status" className="settings-caption" data-status={testResult.status}>{testResult.message}</p>}</div></div><T2SaveActions label="保存搜索服务" dirty={dirty} busy={api.busy} disabled={provider !== saved.provider && !key.trim()} onReset={() => { setProvider(saved.provider); setKey(""); setClear(false); }} onSave={() => void api.change(async () => { await api.call("/my/models/search-api", "PUT", { provider, ...(clear ? { clear_api_key: true } : key ? { api_key: key } : {}) }); setKey(""); setClear(false); onSaved(); })} /></div>;
}
