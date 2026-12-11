// 独立合成页面：复用真实编辑视图、控制器、状态 hook、store、T2/P2 组件；所有 I/O 替换。
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AccessProvider } from "../app/features/access/AccessProvider";
import { AppConfigProvider } from "../app/hooks/useAppConfig";
import { RoleEditPageView } from "../app/pages/RoleEdit/RoleEditView";
import type { RoleEditPageViewScope } from "../app/pages/RoleEdit/RoleEdit";
import { useAppliedRoleMedia } from "../app/hooks/useAppliedRoleMedia";
import { useRoleEditAvatarController } from "../app/pages/RoleEdit/roleEditAvatarController";
import { TEXT_FIELDS, deriveSummary } from "../app/pages/RoleEdit/roleEditDomain";
import { useRoleStore } from "../app/stores";
import { useAuthStore } from "../app/stores/authStore";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { ApiError, roleApi, systemApi, type AvatarGenerationTask, type CompanionLifeSnapshot, type RoleDetail } from "../app/lib/api";
import { T2Button } from "../app/components/ui/t2-button";
import { ChatActivitySheet } from "../app/pages/Chat/ChatActivitySheet";
import { ChatRoleNotch } from "../app/components/layout/ChatRoleNotch";
import "../app/app.css";

const canvas = document.createElement("canvas"); canvas.width = 480; canvas.height = 720;
const ctx = canvas.getContext("2d")!;
ctx.fillStyle = "#eedcc6"; ctx.fillRect(0, 0, 480, 720);
ctx.fillStyle = "#406470"; ctx.fillRect(90, 80, 300, 560);
const syntheticImage = canvas.toDataURL("image/png");
const bytes = Uint8Array.from(atob(syntheticImage.split(",")[1]), c => c.charCodeAt(0));
const saved = JSON.parse(localStorage.getItem("synthetic-role-media-server") || "{}");
const jobs = new Map<string, AvatarGenerationTask>(saved.jobs || []);
const roles = new Map<string, RoleDetail>(saved.roles || []);
let paused = Boolean(saved.paused);
const persistServer = () => localStorage.setItem("synthetic-role-media-server", JSON.stringify({ jobs: [...jobs], roles: [...roles], paused }));
let account = "synthetic-a", counter = jobs.size;
const uploads: { id: number; portrait: string; avatar: string; options: Parameters<typeof roleApi.uploadImages>[4] }[] = [];
let failCrop = false;
let latestCrops: [File, File] | null = null;
const downloads: string[] = [];
let downloadMode: "ready" | "pending" | "fail" = "ready";
let settleDownload: (() => void) | null = null;
let statusFailures = 0;
const statusReads: { roleId: number | undefined; at: number; failed: boolean }[] = [];
let generationRequests = 0;
const key = (id: number) => `${account}:${id}`;
const baseRole = (id: number): RoleDetail => ({ role_id: id, role_name: `合成角色 ${id}`, companion_name: "合成称呼", source_work: "合成作品",
  role_timezone: null, role_background: "核心身份与经历", role_appearance: "历史文字只读兼容", speech_pattern: "温和直接",
  world_setting: "虚构世界", extra_rules: "合成规则", avatar_url: syntheticImage, portrait_url: syntheticImage,
  media_revision: 0, visual_reference_urls: [], base_point: { valence: 0, arousal: .5, control: .5, trust: .5, distance: .5, boundary: .5 }, event_deltas: [] });
const getRole = (id: number) => {
  if (!roles.has(key(id))) roles.set(key(id), baseRole(id));
  return roles.get(key(id))!;
};
window.fetch = async input => {
  const path = String(input);
  if (path.endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
  if (path === "https://synthetic.invalid/api/access/me") {
    return Response.json({ code: 200, data: { permissions: ["roles.manage", "roles.edit.view"], menus: [] } });
  }
  if (path.startsWith("https://synthetic.invalid/api/assets/")) {
    downloads.push(path);
    if (downloadMode === "pending") await new Promise<void>(resolve => { settleDownload = resolve; });
    if (downloadMode === "fail") throw new Error("合成原图下载失败");
    return new Response(bytes, { headers: { "Content-Type": "image/png" } });
  }
  throw new Error(`合成夹具拒绝未声明的请求 ${path}`);
};
await loadRuntimeConfig();
function authorize() {
  setStoredAuthTokens({ accessToken: "synthetic-access", refreshToken: "synthetic-refresh", sessionId: `session-${account}` });
  useAuthStore.setState({ user: { user_id: account, user_name: account } as never, accessToken: "synthetic-access", refreshToken: "synthetic-refresh" });
}
authorize();
systemApi.fetchLocalConfig = async () => ({ role_id: 0 });
roleApi.fetchList = async () => [getRole(1), getRole(2)];
roleApi.fetchDetail = async id => ({ ...getRole(id) });
roleApi.fetchStickers = async () => [];
roleApi.fetchAvatarGenerationStatus = async id => {
  const failed = id === 1 && statusFailures > 0;
  statusReads.push({ roleId: id, at: Date.now(), failed });
  if (failed) { statusFailures -= 1; throw new Error("合成状态读取暂时失败"); }
  return [...jobs.values()].filter(task => task.role_id === id && task.task_id.startsWith(account)).map(task => ({ ...task, automatic_generation_paused: paused }));
};
roleApi.startAvatarGeneration = async id => {
  generationRequests += 1;
  if (paused) throw new ApiError({ errorCode: "ROLE-4002", httpStatus: 503,
    userMessage: "头像自动生成暂时关闭，请稍后重试；已有任务和图片已保留，仍可手动上传或从原图调整" });
  const task: AvatarGenerationTask = { task_id: `${account}-${++counter}`, role_id: id, kind: "avatar", state: "pending", phase: "queued",
    error_code: null, error_message: null, avatar_url: null, attempt_count: 0, last_attempt_at: null, started_at: null, finished_at: null,
    completion_mode: "auto_applied", application_status: "pending" };
  jobs.set(key(id), task); persistServer(); return { ...task };
};
roleApi.uploadImages = async (id, portrait, avatar, _backend, options) => {
  uploads.push({ id, portrait: portrait.name, avatar: avatar.name, options });
  if (failCrop) {
    failCrop = false;
    throw new Error("模拟两张图片保存失败");
  }
  latestCrops = [portrait, avatar];
  const role = getRole(id);
  if (options?.mediaRevision !== role.media_revision) throw new Error("媒体版本已变更");
  const updated = { ...role, media_revision: role.media_revision! + 1, avatar_url: syntheticImage, portrait_url: syntheticImage };
  roles.set(key(id), updated); persistServer(); return updated;
};
roleApi.uploadVisualReference = async id => {
  const role = getRole(id), visual_reference_urls = ["/api/assets/synthetic-reference"];
  roles.set(key(id), { ...role, visual_reference_urls });
  return { role_id: id, visual_reference_urls, visual_reference_evidence: [] };
};
roleApi.deleteVisualReference = async id => ({ role_id: id, visual_reference_urls: [], visual_reference_evidence: [] });
function selectRole(id: number) {
  const role = { ...getRole(id) };
  useRoleStore.setState({ currentRole: role, loadedSnapshot: role, requestedRoleId: id, selectedRoleId: id, loadedRoleId: id, notice: "", error: null });
}
selectRole(1);
const roleMedia = {
  // 编辑页与跨路由监听各有一个读取者，同一轮都遇到短暂读取失败。
  failNextStatus: () => { statusFailures = 2; },
  statusReads: () => statusReads, generationRequests: () => generationRequests,
  setPaused: (value: boolean) => { paused = value; persistServer(); window.dispatchEvent(new Event("t2-avatar-task-started")); },
  setDownloadMode: (mode: typeof downloadMode) => { downloadMode = mode; },
  settleDownload: () => { settleDownload?.(); settleDownload = null; },
  finish: (id = 1) => {
    const task = jobs.get(key(id)); if (!task) throw new Error("no synthetic job");
    task.state = "succeeded"; task.phase = "done"; task.application_status = "applied";
    task.original_asset_id = "synthetic-original"; task.original_url = "/api/assets/synthetic-original";
    const role = getRole(id);
    roles.set(key(id), { ...role, avatar_url: syntheticImage, portrait_url: syntheticImage,
      media_revision: role.media_revision! + 1, original_url: task.original_url, original_asset_id: task.original_asset_id });
    persistServer();
  },
  jobs: () => [...jobs.values()], uploads: () => uploads, downloads: () => downloads,
  image: () => syntheticImage, currentRevision: () => useRoleStore.getState().currentRole?.media_revision,
  failNextCrop: () => { failCrop = true; },
  exportedCrops: async () => Promise.all((latestCrops ?? []).map(async file => {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const opaque = rgba.every((byte, i) => i % 4 !== 3 || byte === 255);
    return { width: bitmap.width, height: bitmap.height, opaque, middle: [...context.getImageData(240, bitmap.height / 2, 1, 1).data] };
  })),
};
declare global {
  interface Window { roleMedia: typeof roleMedia }
}
window.roleMedia = roleMedia;
function Editor({ roleId }: { roleId: number }) {
  const currentRole = useRoleStore(state => state.currentRole);
  const media = useRoleEditAvatarController({ runtime: { backendPath: "https://synthetic.invalid", remoteReady: true }, routeRoleId: roleId,
    currentRole });
  const [detailField, setDetailField] = useState<string | null>(null);
  const [detailDraft, setDetailDraft] = useState("");
  const scope = { ...media, currentRole, TEXT_FIELDS, deriveSummary, routeRoleId: roleId,
    runtime: { remoteReady: true, backendPath: "https://synthetic.invalid" }, roleAvatarUrl: currentRole?.avatar_url,
    roleReferences: (currentRole?.visual_reference_urls || []).map(url => ({ url, title: "合成参考图" })),
    operationToast: "", operationTone: "info", dismissOperationToast: () => {}, saving: false, devPanelOpen: false,
    relationshipDebug: { saving: false },
    navigate: () => {}, saveRoleWithNormalizedTimezone: () => {}, openDeveloperPanel: () => {},
    isFollowingUserTimezone: true, defaultRoleTimezone: "UTC", roleTimezoneDraft: null, roleTimezoneOptions: [], setRoleTimezoneDraft: () => {},
    updateCurrentRole: (patch: Partial<RoleDetail>) => useRoleStore.getState().updateCurrentRole(patch),
    openDetail: (field: string) => { setDetailField(field); setDetailDraft(String(currentRole?.[field as keyof RoleDetail] || "")); },
    detailField, detailDraft, detailMeta: TEXT_FIELDS.find(field => field.key === detailField), setDetailDraft,
    closeDetail: () => setDetailField(null), saveDetail: () => setDetailField(null), hasRoleImage: true, setToastMsg: () => {},
  } as unknown as RoleEditPageViewScope;
  return <RoleEditPageView scope={scope} />;
}
const lifeSnapshot: CompanionLifeSnapshot = {
  role_id: 1,
  role_local_time: "2026-11-18T09:05:00",
  presence_state: "occupied",
  current_activity: "正在进镇，去冒险者公会处理委托，可能会晚一点看到你的消息，回来后会回复",
  current_activity_until: null,
  current_concern: null,
  latest_episode_summary: null,
  next_life_anchor: null,
  relationship_stage: "朋友",
  freshness: { status: "fresh", as_of: null, age_seconds: null },
  provenance: [],
};

function Fixture() {
  useAppliedRoleMedia("https://synthetic.invalid", true);
  const [editing, setEditing] = useState(true), [roleId, setRoleId] = useState(1);
  return <div className="app-viewport-shell relative h-screen overflow-hidden">
    <div className="chat-topbar">
      <div className="chat-role-anchor">
        <ChatRoleNotch name="芙莉莲" label="" kind="blocked" connected>
          <ChatActivitySheet roleId={1} roleName="芙莉莲" snapshot={lifeSnapshot} status="current" />
        </ChatRoleNotch>
      </div>
    </div>
    <nav className="flex gap-2 px-2 pb-2 pt-20">
    <T2Button onClick={() => setEditing(!editing)}>{editing ? "离开编辑" : "返回编辑"}</T2Button>
    <T2Button onClick={() => { const id = roleId === 1 ? 2 : 1; selectRole(id); setRoleId(id); }}>切换角色</T2Button>
    <T2Button onClick={() => { account = account === "synthetic-a" ? "synthetic-b" : "synthetic-a"; authorize(); selectRole(roleId); }}>切换账号</T2Button>
  </nav>{editing ? <Editor roleId={roleId} /> : <p>独立合成离页状态</p>}</div>;
}
createRoot(document.getElementById("root")!).render(<MemoryRouter><AppConfigProvider sessionKey="role-media-fixture"><AccessProvider><Fixture /></AccessProvider></AppConfigProvider></MemoryRouter>);
