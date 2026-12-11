// 复用完整工坊页面、草稿、恢复 hook 与 T² 组件；只替换外部 I/O。
import { createRoot } from "react-dom/client";
import { AccessProvider } from "../app/features/access/AccessProvider";
import { workshopFixtureAccessResponse } from "./workshop-fixture-access";
import { AppConfigProvider } from "../app/hooks/useAppConfig";
import { MemoryRouter } from "react-router";
import WorkshopShell from "../app/features/role-workshop/WorkshopShell";
import { createFreshDraft, saveDraft, storageKey } from "../app/features/role-workshop/draftStore";
import { recoverWorkshopDraft, type WorkshopRecovery } from "../app/features/role-workshop/taskRecovery";
import { workshopApi } from "../app/features/role-workshop/api";
import { systemApi, taskCenterApi } from "../app/lib/api";
import { createAccountOwnerKey } from "../app/lib/account-scope";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { useAuthStore } from "../app/stores/authStore";
import { ApiError } from "../app/lib/api-error";
import "../app/app.css";

const params = new URLSearchParams(window.location.search);
const taskId = params.get("task_id") || "first";
const scenario = params.get("case");
const input = { name: "合成角色", sourceWork: "合成作品", immersion: true };
const candidates = { background: ["已有设定-background"], speech_pattern: ["已有设定-speech_pattern"],
  world_setting: ["已有设定-world_setting"], extra_rules: ["已有设定-extra_rules"] };
const profile = {
  candidates_by_field: candidates,
  summaries_by_field: candidates,
  base_values: { valence: 0, arousal: .5, control: .5, trust: .5, distance: .5, boundary: .5 }, event_deltas: [],
} satisfies NonNullable<WorkshopRecovery["profile"]>;
const paidMemory = taskId === "paid-memory";
const missingChannel = taskId === "missing-channel";
const memoryFailure = paidMemory || missingChannel;
const recovery: WorkshopRecovery = { task_id: taskId, kind: memoryFailure ? "memory" : "profile", state: "failed", input,
  regenerate_field: taskId === "first" || memoryFailure ? null : "extra_rules", source_profile_task_id: "original-profile",
  profile: taskId === "first" ? null : profile, memories: null, error_code: "WS-3006", skip_search: false,
  can_restore_candidates: memoryFailure,
  failures: memoryFailure ? [{ label: "记忆", error_code: "WS-3005", official: true, request_id: "4".repeat(32),
    receipt: paidMemory
      ? { stage: "result_returned", http_status: 200, settled_credits: "0.99547500", result_available: true }
      : { stage: "provider_no_channel", http_status: 503, settled_credits: null } }] : undefined };
const requests: string[] = [], starts: string[] = [];
const reads: string[] = [], creates: string[] = [];
const restores: string[] = [];
window.fetch = async value => {
  if (new URL(String(value), location.origin).pathname === "/api/access/me") return workshopFixtureAccessResponse();
  if (String(value).endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
  throw new Error("合成夹具拒绝未声明的外部请求");
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "synthetic-access", sessionId: "workshop-session" }, "https://synthetic.invalid");
useAuthStore.setState({ user: { user_id: "synthetic-workshop", user_name: "合成账号" } as never,
  accessToken: "synthetic-access", status: "authenticated", isAuthenticated: true, hydrated: true });
systemApi.fetchLocalConfig = async () => ({ role_id: 0 });
taskCenterApi.fetchWorkshopRecovery = async id => {
  requests.push(id);
  if (id === "missing") throw new Error("任务不存在");
  return recovery;
};
taskCenterApi.restoreWorkshopCandidates = async id => {
  restores.push(id);
  if (!paidMemory || id !== taskId) throw new Error("只能读取原任务");
  return { ...recovery, memories: { seed_tags: ["候选"], memory_candidates: [
    { id: "original-memory", display_title: "原收据中的候选", content: "这是合成响应中的已付费候选。", kind: "memory", tags: [], confidence: 1 },
  ] } };
};
workshopApi.startProfileTask = async () => { starts.push("profile"); throw new Error("恢复不能自动生成"); };
workshopApi.startMemoryTask = async () => { starts.push("memory"); throw new Error("恢复不能自动生成"); };
const owner = createAccountOwnerKey({ backendPath: "https://synthetic.invalid", accountId: "synthetic-workshop" });
if (params.get("local")) {
  const draft = params.get("local") === "matching" ? recoverWorkshopDraft(createFreshDraft(), { ...recovery, profile })
    : { ...createFreshDraft(), name: "另一角色", sourceWork: "另一作品" };
  if (params.get("local") === "matching") draft.step2.selections.background.value = "本机已修改背景";
  saveDraft(localStorage, draft, owner);
}
if (scenario === "quota") {
  const draft = recoverWorkshopDraft(createFreshDraft(), { ...recovery, profile });
  draft.stage = 3;
  draft.step3Result = { memoryCandidates: [], seedTagsInitial: [], profileHash: "fixture" };
  saveDraft(localStorage, draft, owner);
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function(key, value) {
    if (key === storageKey(owner)) throw new DOMException("测试配额用尽", "QuotaExceededError");
    return setItem.call(this, key, value);
  };
  workshopApi.create = async value => {
    creates.push(value.creation_token ?? "");
    if (creates.length === 1) throw new Error("创建回执暂未收到");
    return { status: "ok", data: { name: value.name, character_id: 42 } };
  };
} else if (scenario === "forbidden" || scenario === "interrupted") {
  const draft = { ...createFreshDraft(), name: input.name, sourceWork: input.sourceWork, immersion: true,
    activeTask: { taskId: "original-task", taskKind: "profile" as const, intent: { kind: "profile" as const, input } } };
  saveDraft(localStorage, draft, owner);
  workshopApi.getTask = async id => {
    reads.push(id);
    if (reads.length <= (scenario === "forbidden" ? 1 : 3)) {
      throw new ApiError({ errorCode: "fixture", httpStatus: scenario === "forbidden" ? 403 : 503,
        userMessage: "任务读取暂时失败" });
    }
    return { status: "ok", data: { task_id: id, kind: "profile", state: "failed", phase: "done", error: null,
      shards: [], result: null, started_at_ms: null, finished_at_ms: null, elapsed_ms: 0,
      progress: { completed: 0, total: 0 }, warnings: [] } } as never;
  };
}
const workshopRecovery = { requests: () => requests, starts: () => starts,
  reads: () => reads, creates: () => creates, restores: () => restores };
declare global {
  interface Window { workshopRecovery: typeof workshopRecovery }
}
window.workshopRecovery = workshopRecovery;
createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={[scenario ? "/workshop" : `/workshop?task_id=${taskId}`]}>
    <AppConfigProvider sessionKey="workshop-session">
      <AccessProvider><div className="app-viewport-shell h-screen"><WorkshopShell /></div></AccessProvider>
    </AppConfigProvider>
  </MemoryRouter>,
);
