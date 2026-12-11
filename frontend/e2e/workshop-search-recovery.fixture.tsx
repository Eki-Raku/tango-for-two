import { AccessProvider } from "../app/features/access/AccessProvider";
import { workshopFixtureAccessResponse } from "./workshop-fixture-access";
// 完整工坊与真实 HTTP 客户端的受控错误回归；不代替部署业务验收。
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AppConfigProvider } from "../app/hooks/useAppConfig";
import WorkshopShell from "../app/features/role-workshop/WorkshopShell";
import { api } from "../app/lib/api";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { useAuthStore } from "../app/stores/authStore";
import "../app/app.css";

const scenario = new URLSearchParams(location.search).get("case") || "incomplete";
const starts: { skip_search?: boolean; name: string; source_work: string; immersion: string }[] = [];
const candidates = { background: ["合成背景"], speech_pattern: ["合成口吻"], world_setting: ["合成世界"], extra_rules: ["合成规则"] };
const base = { kind: "profile", phase: "done", started_at_ms: Date.now(), finished_at_ms: null,
  elapsed_ms: 1, shards: [], progress: { completed: 0, total: 4 }, warnings: [] };
const envelope = (data: unknown) => new Response(JSON.stringify({ code: 200, msg: "ok", data: { status: "ok", data } }),
  { headers: { "Content-Type": "application/json" } });

window.fetch = async (value, init) => {
  const path = new URL(String(value), location.origin).pathname;
  if (new URL(String(value), location.origin).pathname === "/api/access/me") return workshopFixtureAccessResponse();
  if (path === "/t2-config.json") return new Response(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
  if (path.endsWith("/profile-candidates/start")) {
    starts.push(JSON.parse(String(init?.body || "{}")));
    if (starts.length === 1 && scenario === "transport") throw new TypeError("private transport detail");
    if (starts.length === 1 && scenario === "response") return new Response("private upstream body", { status: 502 });
    return envelope({ ...base, task_id: `search-${starts.length}`, state: "pending", result: null, error: null });
  }
  if (/\/workshop\/tasks\/search-\d+$/.test(path)) {
    const failed = starts.length === 1;
    return envelope({ ...base, task_id: path.split("/").at(-1), state: failed ? "failed" : "succeeded",
      error: failed ? { error_code: scenario === "budget" ? "LLM-2006" : "WS-3007", error_message: "旧错误提示" } : null,
      result: failed ? null : { status: "ok", data: { candidates_by_field: candidates, summaries_by_field: candidates,
        base_values: { valence: 0, arousal: .5, control: .5, trust: .5, distance: .5, boundary: .5 }, event_deltas: [] } },
    });
  }
  throw new Error("合成夹具拒绝未声明请求");
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "synthetic-access", refreshToken: "synthetic-refresh", sessionId: "search-session" });
useAuthStore.setState({ user: { user_id: "synthetic-search", user_name: "合成账号" } as never,
  accessToken: "synthetic-access", refreshToken: "synthetic-refresh" });
api.fetchLocalConfig = async () => ({ role_id: 0 });
const searchRecoveryFixture = { starts: () => starts };
declare global {
  interface Window { searchRecoveryFixture: typeof searchRecoveryFixture }
}
window.searchRecoveryFixture = searchRecoveryFixture;
createRoot(document.getElementById("root")!).render(<MemoryRouter initialEntries={["/workshop"]}>
  <AppConfigProvider sessionKey="search-session"><AccessProvider><div className="app-viewport-shell h-screen"><WorkshopShell /></div></AccessProvider></AppConfigProvider>
</MemoryRouter>);
