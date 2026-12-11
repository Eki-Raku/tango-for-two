import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { T2Combobox } from "~/components/ui/t2-combobox";
import { T2Button } from "~/components/ui/t2-button";
import { activeCatalogSync, syncPrivateCatalog } from "./privateCatalogSync";
import type { SettingsApi } from "./useSettingsApi";

export type PrivateCatalog = {
  connection_revision: number;
  state: "never_synced" | "ready" | "error";
  models: { id: string; provider: string }[];
  last_synced_at: string | null;
  last_error_code: string | null;
};

/** 缓存读取和显式同步共享同一选型框；切换连接使旧响应失效。 */
export function PrivateModelPicker({ api, connectionId, revision, value, onChange, disabled, id }: {
  api: SettingsApi; connectionId: number | null; revision?: number; value: string;
  onChange: (value: string) => void; disabled?: boolean; id: string;
}) {
  const [loaded, setLoaded] = useState<{ key: string; catalog: PrivateCatalog } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const lifecycle = useRef<AbortController | null>(null);
  const requestNumber = useRef(0);
  const syncingRef = useRef(false);
  const { call, notify } = api;
  const key = `${connectionId}:${revision}`;
  const catalog = loaded?.key === key ? loaded.catalog : null;
  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
    const requestId = ++requestNumber.current;
    setLoaded(null); setFailedKey(null); setSyncing(false); syncingRef.current = false;
    if (connectionId) void (activeCatalogSync(call, connectionId, revision) ?? call<PrivateCatalog>(`/my/models/connections/${connectionId}/catalog`, "GET", undefined, controller.signal))
      .then(catalog => { if (!controller.signal.aborted && requestId === requestNumber.current) setLoaded({ key, catalog }); })
      .catch(() => { if (!controller.signal.aborted && requestId === requestNumber.current) { setFailedKey(key); notify("目录读取失败，可手填模型", "error"); } });
    return () => controller.abort();
  }, [call, notify, connectionId, revision, key]);
  async function sync() {
    const controller = lifecycle.current;
    if (!connectionId || disabled || syncingRef.current || !controller || controller.signal.aborted) return;
    syncingRef.current = true; setSyncing(true);
    const requestId = ++requestNumber.current;
    try {
      const next = await syncPrivateCatalog(api.call, connectionId, revision);
      if (controller.signal.aborted || requestId !== requestNumber.current) return;
      setLoaded({ key, catalog: next }); setFailedKey(null);
      api.notify(next.state === "error" ? "同步失败，仍可手填模型或使用已有目录" : `已同步 ${next.models.length} 个模型`, next.state === "error" ? "error" : undefined);
    } catch {
      if (!controller.signal.aborted && requestId === requestNumber.current) { setFailedKey(key); api.notify("同步失败，仍可手填模型或使用已有目录", "error"); }
    } finally {
      if (!controller.signal.aborted && requestId === requestNumber.current) { setSyncing(false); syncingRef.current = false; }
    }
  }
  const status = syncing ? "同步中…" : failedKey === key || catalog?.state === "error" ? "目录未更新，可继续手填" : !connectionId ? "先选择连接" : !catalog ? "读取目录中" : catalog.state === "never_synced" ? "尚未同步" : `${catalog.models.length} 个目录模型`;
  return <div className="private-model-picker">
    <T2Combobox key={key} id={id} label="模型名称" allowCustom value={value} onValueChange={onChange} disabled={disabled}
      options={(catalog?.models ?? []).map(model => ({ value: model.id, label: model.id, detail: model.provider }))}
      placeholder="搜索模型或供应商，也可手填模型 ID" emptyLabel="无匹配项，可直接使用输入的模型 ID" />
    <div className="private-catalog-tools"><span role="status">{status}</span><T2Button variant="ghost" size="sm" disabled={disabled || !connectionId || syncing} onClick={() => void sync()}><RefreshCw className={syncing ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />{catalog?.last_synced_at ? "刷新目录" : "同步目录"}</T2Button></div>
  </div>;
}
