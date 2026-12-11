import { AccessProvider } from "../app/features/access/AccessProvider";
import { workshopFixtureAccessResponse } from "./workshop-fixture-access";
// 完整工坊的受控取消回执，不连接真实账号、模型或任务服务。
import { createRoot } from "react-dom/client";
import { AppConfigProvider } from "../app/hooks/useAppConfig";
import { MemoryRouter, useLocation } from "react-router";
import WorkshopShell from "../app/features/role-workshop/WorkshopShell";
import { createFreshDraft, saveDraft } from "../app/features/role-workshop/draftStore";
import { initialFieldState } from "../app/features/role-workshop/cursorReducer";
import { workshopApi } from "../app/features/role-workshop/api";
import { api } from "../app/lib/api";
import { createAccountOwnerKey } from "../app/lib/account-scope";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { useAuthStore } from "../app/stores/authStore";
import type { TaskEnvelope, WorkshopEnvelope } from "../app/features/role-workshop/types";
import "../app/app.css";

window.fetch = async value => {
  if (new URL(String(value), location.origin).pathname === "/api/access/me") return workshopFixtureAccessResponse();
  if (String(value).endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
  throw new Error("受控取消夹具拒绝外部请求");
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "synthetic-access", refreshToken: "synthetic-refresh", sessionId: "cancel-session" });
useAuthStore.setState({ user: { user_id: "synthetic-cancel", user_name: "合成账号" } as never,
  accessToken: "synthetic-access", refreshToken: "synthetic-refresh" });
api.fetchLocalConfig = async () => ({ role_id: 0 });
const draft = createFreshDraft();
const candidates = { background: ["原背景"], speech_pattern: ["原口吻"], world_setting: ["原世界"], extra_rules: ["手工保留规则"] };
Object.assign(draft, { name: "合成角色", sourceWork: "合成作品", stage: 2,
  step1Result: { candidatesByField: candidates, summariesByField: candidates, queryHash: "fixture", sourceProfileTaskId: "original",
    roleNameEn: "", baseValues: {}, eventDeltas: [] }, step2: initialFieldState(candidates) });
saveDraft(localStorage, draft, createAccountOwnerKey({ backendPath: "https://synthetic.invalid", accountId: "synthetic-cancel" }));
let starts = 0, cancels = 0, polls = 0;
let raceState: TaskEnvelope["state"] | "" = "";
let startedInput: Parameters<typeof workshopApi.startProfileTask>[0];
let resolvePoll: ((result: WorkshopEnvelope<TaskEnvelope>) => void) | undefined;
let resolveCancel: (result: WorkshopEnvelope<TaskEnvelope>) => void;
let rejectCancel: (error: Error) => void;
const task = (id: string, state: TaskEnvelope["state"] = "running"): TaskEnvelope => ({ task_id: id, kind: "profile", state, phase: "fan_out", started_at_ms: Date.now(),
  finished_at_ms: null, progress: { completed: 0, total: 1 }, elapsed_ms: 0,
  shards: [{ key: "extra_rules", state: "running", substage: null, error_code: null, started_at_ms: null, finished_at_ms: null }],
  warnings: [], result: null, error: null });
workshopApi.startProfileTask = async input => { startedInput = input; return { status: "ok", data: task(`controlled-${++starts}`) }; };
workshopApi.getTask = async id => {
  polls += 1;
  if (raceState) return new Promise(resolve => { resolvePoll = resolve; });
  return { status: "ok", data: task(id) };
};
workshopApi.cancelTask = async () => {
  cancels += 1;
  if (resolvePoll) {
    const result: TaskEnvelope["result"] = raceState === "succeeded" ? { status: "ok", data: { field: "extra_rules", value: "迟到规则不得采用", summary: "迟到规则",
      placeholder: false, regeneration_revision: startedInput.regenerationContext?.revision,
      field_outcome: { state: "succeeded", reason_code: "", reason_message: "", retryable: false } } } : null;
    resolvePoll({ status: "ok", data: { ...task("controlled-1", raceState || "running"), result } });
    resolvePoll = undefined;
  }
  return new Promise((resolve, reject) => { resolveCancel = resolve; rejectCancel = reject; });
};
const workshopCancel = {
  counts: () => ({ starts, cancels, polls }),
  armRace: (state: TaskEnvelope["state"]) => { raceState = state; },
  settle: (state: TaskEnvelope["state"] | "network" | "error-envelope") => {
    if (state === "network") rejectCancel(new Error("Failed to fetch"));
    else if (state === "error-envelope") resolveCancel({ status: "error", error_code: "WS-9000", error_message: "受控错误" });
    else resolveCancel({ status: "ok", data: task("controlled-1", state) });
  },
};
declare global {
  interface Window { workshopCancel: typeof workshopCancel }
}
window.workshopCancel = workshopCancel;
function LocationEcho() { return <output data-testid="path">{useLocation().pathname}</output>; }
createRoot(document.getElementById("root")!).render(<MemoryRouter initialEntries={["/workshop"]}>
  <AppConfigProvider sessionKey="cancel-session"><AccessProvider><div className="app-viewport-shell h-screen"><WorkshopShell /><LocationEcho /></div></AccessProvider></AppConfigProvider>
</MemoryRouter>);
