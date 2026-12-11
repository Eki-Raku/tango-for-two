import { isTauri } from "@tauri-apps/api/core";
import { useSearchParams } from "react-router";
import { usePanelFade } from "~/components/transition/usePanelFade";
import { SceneReady } from "~/components/transition/SceneCut";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppConfig } from "~/hooks/useAppConfig";
import { createAccountSessionKey, selectCurrentAuthSessionId } from "~/lib/account-scope";
import { selectAuthUser, useAuthStore } from "~/stores/authStore";
import { T2Toast } from "~/components/ui/t2-toast";
import { useT2Notice } from "~/hooks/useT2Notice";
import { BellRing, Palette, Gauge, Network, ChevronRight, ChevronLeft, Compass, Shield, Info } from "lucide-react";
import { useAccess } from "~/features/access/AccessProvider";
import { useSettingsApi } from "~/features/settings/useSettingsApi";
import "./Settings.css";

import { personalSettingsDestinations, resolveSettingsDestination, type SettingsDestination } from "./settingsNavigation";

import { SaveStateContext } from "~/components/ui/t2-save-actions";
import { useUnsavedChangesScope } from "~/components/transition/UnsavedChangesProvider";
const PersonalSettingsPanels = lazy(() => import("./PersonalSettingsPanels"));

export default function SettingsPage() {
  const runtime = useAppConfig();
  const accountId = useAuthStore(selectAuthUser)?.user_id || "";
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const key = createAccountSessionKey({ backendPath: runtime.backendPath, accountId, sessionId });
  return key ? <ScopedSettingsPage key={key} /> : null;
}

function ScopedSettingsPage() {
  const runtime = useAppConfig();
  const access = useAccess();
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const { notice, pushNotice, clearNotice } = useT2Notice();
  const api = useSettingsApi(runtime.backendPath, pushNotice);
  const [pendingGroups, setPendingGroups] = useState<Record<string, boolean>>({});
  const reportPending = useCallback((group: string, pending: boolean) => {
    setPendingGroups(previous => previous[group] === pending ? previous : { ...previous, [group]: pending });
  }, []);
  const dirty = api.busy || Object.values(pendingGroups).some(Boolean);
  useUnsavedChangesScope({
    active: dirty,
    saving: api.busy,
    title: "设置尚未保存",
    description: "离开会放弃仍未保存的修改；已经保存的分组不受影响。",
    confirmLabel: "放弃修改并离开",
    cancelLabel: "继续编辑",
  });
  const [params, setParams] = useSearchParams();
  const destinations = personalSettingsDestinations(access.can);
  const { destination, restricted, tab: targetTab, panel } = resolveSettingsDestination(params, destinations);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update); update();
    return () => media.removeEventListener("change", update);
  }, []);
  const directory = params.get("view") === "directory" || !params.has("tab");
  const showingDirectory = narrow && directory;
  const tab = restricted || showingDirectory ? "" : targetTab;
  const [visited, setVisited] = useState<string[]>([]);
  const [visitedPersonalModels, setVisitedPersonalModels] = useState(false);
  const navRef = useRef<HTMLElement>(null), contentRef = useRef<HTMLDivElement>(null);
  const directoryScroll = useRef(0), lastDirectoryItem = useRef(destination.id);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const wasDirectory = useRef(showingDirectory);
  const retainedPersonalPanel = useRef("personal");
  const lastModelPanels = useRef<Record<string, string>>({});
  const personalModelsSelected = tab === "models" && destination.group === "个人设置";
  if (tab === "models" && panel) {
    if (personalModelsSelected) retainedPersonalPanel.current = panel;
    lastModelPanels.current[destination.id] = panel;
  }
  usePanelFade(contentRef, destination.id);
  useEffect(() => {
    if (tab) setVisited(previous => previous.includes(tab) ? previous : [...previous, tab]);
    if (personalModelsSelected) setVisitedPersonalModels(true);
  }, [tab, personalModelsSelected]);
  useLayoutEffect(() => {
    if (showingDirectory && !wasDirectory.current) {
      if (navRef.current) navRef.current.scrollTop = directoryScroll.current;
      navRef.current?.querySelector<HTMLButtonElement>(`[data-destination="${lastDirectoryItem.current}"]`)?.focus({ preventScroll: true });
    } else if (!showingDirectory && wasDirectory.current) detailTitle.current?.focus({ preventScroll: true });
    wasDirectory.current = showingDirectory;
  }, [showingDirectory]);
  const navigate = (item: SettingsDestination) => {
    directoryScroll.current = navRef.current?.scrollTop ?? 0; lastDirectoryItem.current = item.id;
    setParams(previous => { const next = new URLSearchParams(previous); next.set("tab", item.tab); next.delete("view");
      if (item.panel) next.set("panel", lastModelPanels.current[item.id] ?? item.panel); else next.delete("panel"); return next; }, { preventScrollReset: true });
  };
  const mounted = (id: string) => destinations.some(item => item.allowed && item.tab === id) && (tab === id || visited.includes(id));
  const personalModelsMounted = destinations.some(item => item.id === "personal" && item.allowed) && (personalModelsSelected || visitedPersonalModels);
  const firstAllowed = destinations.find(item => item.allowed);
  const icons = { appearance: Palette, usage: Gauge, personal: Network, notifications: BellRing, guide: Compass, about: Info };
  return <SaveStateContext.Provider value={reportPending}><div className="settings-workspace" data-directory={showingDirectory}><SceneReady state={runtime.remoteReady || (isTauri() && targetTab === "about") ? "ready" : "pending"} />
    <T2Toast placement="top" message={notice.message} tone={notice.tone} onDismiss={clearNotice} />
    <nav ref={navRef} className="settings-navigation soft-scrollbar" aria-label="设置目录">
      <h2>个人设置</h2>
      {destinations.filter(item => item.allowed).map(item => {
        const Icon = icons[item.id as keyof typeof icons];
        return <button key={item.id} type="button" data-destination={item.id} aria-current={destination.id === item.id && !restricted ? "page" : undefined}
          aria-controls={`settings-${item.tab}`} onClick={() => navigate(item)}><Icon aria-hidden="true" /><span>{item.label}</span><ChevronRight className="settings-nav-arrow" aria-hidden="true" /></button>;
      })}
    </nav>
    <div className="settings-detail">
    <header className="settings-detail-header"><button type="button" className="settings-directory-back" onClick={() => setParams(previous => { const next = new URLSearchParams(previous); next.set("view", "directory"); return next; }, { preventScrollReset: true })}><ChevronLeft aria-hidden="true" />设置目录</button><h1 ref={detailTitle} tabIndex={-1}>{destination.label}</h1></header>
    <div ref={contentRef} className="settings-content soft-scrollbar" data-module={targetTab}>
      {restricted && <section className="settings-restricted" role="status"><Shield aria-hidden="true" /><h2>此设置暂不可访问</h2><p>当前账号没有访问「{destination.label}」的权限。</p>{firstAllowed && <button type="button" onClick={() => navigate(firstAllowed)}>返回设置</button>}</section>}
      {<Suspense fallback={null}>
        <PersonalSettingsPanels backendPath={runtime.backendPath} remoteReady={runtime.remoteReady} theme={runtime.theme}
          onNotice={pushNotice} sessionId={sessionId}
          tab={tab} panel={retainedPersonalPanel.current} mounted={mounted}
          personalModelsMounted={personalModelsMounted} personalModelsSelected={personalModelsSelected} />
      </Suspense>}
    </div></div>
  </div></SaveStateContext.Provider>;
}
