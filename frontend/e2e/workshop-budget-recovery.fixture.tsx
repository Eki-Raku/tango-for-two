// 完整工坊页面的受控预算恢复；外部 I/O 全部替换，不消耗实际预算。
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AccessProvider } from "../app/features/access/AccessProvider";
import { workshopFixtureAccessResponse } from "./workshop-fixture-access";
import { AppConfigProvider } from "../app/hooks/useAppConfig";
import WorkshopShell from "../app/features/role-workshop/WorkshopShell";
import { workshopApi } from "../app/features/role-workshop/api";
import { api, taskCenterApi } from "../app/lib/api";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { useAuthStore } from "../app/stores/authStore";
import "../app/app.css";

const scenario = new URLSearchParams(location.search).get("case") || "async";
const input = { name: "合成角色", sourceWork: "合成作品", immersion: true };
const candidates = { background: ["合成背景"], speech_pattern: ["合成口吻"], world_setting: ["合成世界"], extra_rules: ["合成规则"] };
const requests: unknown[] = [];
const base = { kind: "profile", phase: "done", started_at_ms: 1, finished_at_ms: 2, elapsed_ms: 1,
  shards: [], progress: { completed: 0, total: 4 }, warnings: [] };
const error = { ...(scenario !== "without-status" ? { status: "error" } : {}),
  error_code: "LLM-2006", error_message: "今日模型预算不足，请在设置中查看用量或调整预算" };
window.fetch = async (value, init) => {
  const { pathname } = new URL(String(value), location.origin);
  if (pathname === "/api/access/me") return workshopFixtureAccessResponse();
  if (pathname === "/api/system/config" && init?.method === "POST") return Response.json({ code: 200, data: { role_id: 0 } });
  if (String(value).endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
  throw new Error("合成夹具拒绝未声明的外部请求");
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "synthetic-access", sessionId: "budget-session" }, "https://synthetic.invalid");
useAuthStore.setState({ user: { user_id: "synthetic-ordinary", user_name: "合成普通账号" } as never,
  accessToken: "synthetic-access", refreshToken: "synthetic-refresh" });
api.fetchLocalConfig = async () => ({ role_id: 0 });
taskCenterApi.fetchWorkshopRecovery = async () => ({ task_id: "old-budget-task", kind: "profile", state: "failed", input,
  regenerate_field: null, source_profile_task_id: null, profile: null, memories: null, error_code: "LLM-2006", skip_search: false });
workshopApi.startProfileTask = async value => {
  requests.push(value);
  return { status: "ok", data: { ...base, task_id: `budget-task-${requests.length}`, state: "pending", result: null, error: null } } as never;
};
workshopApi.getTask = async taskId => ({ status: "ok", data: {
  ...base, task_id: taskId,
  ...(requests.length === 1 && scenario !== "restored" ? { state: "failed", error, result: null } : {
    state: "succeeded", error: null, result: { status: "ok", data: {
      candidates_by_field: candidates, summaries_by_field: candidates,
      base_values: { valence: 0, arousal: .5, control: .5, trust: .5, distance: .5, boundary: .5 }, event_deltas: [],
    } },
  }),
} }) as never;
workshopApi.startMemoryTask = async () => { throw new Error("不应调用记忆模型"); };
const budgetRecoveryFixture = { requests: () => requests };
declare global {
  interface Window { budgetRecoveryFixture: typeof budgetRecoveryFixture }
}
window.budgetRecoveryFixture = budgetRecoveryFixture;
createRoot(document.getElementById("root")!).render(<MemoryRouter initialEntries={[
  scenario === "restored" ? "/workshop?task_id=old-budget-task" : "/workshop",
]}><AppConfigProvider sessionKey="budget-session"><AccessProvider><div className="app-viewport-shell h-screen"><WorkshopShell /></div></AccessProvider></AppConfigProvider></MemoryRouter>);
