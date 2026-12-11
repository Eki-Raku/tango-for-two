import { AccessProvider } from "../app/features/access/AccessProvider";
import { workshopFixtureAccessResponse } from "./workshop-fixture-access";
// 完整工坊的参考图/查看新增边界；只使用合成草稿、候选和本地 PNG，不连接业务服务。
import { createRoot } from "react-dom/client";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { AppConfigProvider } from "../app/hooks/useAppConfig";
import WorkshopShell from "../app/features/role-workshop/WorkshopShell";
import { workshopApi } from "../app/features/role-workshop/api";
import { initialFieldState } from "../app/features/role-workshop/cursorReducer";
import { createFreshDraft, loadDraft, normalizeFieldOutcomes, saveDraft } from "../app/features/role-workshop/draftStore";
import { computeProfileHash, computeQueryHash } from "../app/features/role-workshop/hashUtils";
import type { MemoryCandidate } from "../app/features/role-workshop/types";
import { api } from "../app/lib/api";
import { createAccountOwnerKey } from "../app/lib/account-scope";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { useAuthStore } from "../app/stores/authStore";
import "../app/app.css";

const params = new URLSearchParams(location.search);
const memoryMode = params.get("case") === "memory";
const backendPath = "https://synthetic.invalid";
const owner = createAccountOwnerKey({ backendPath, accountId: "synthetic-boundaries" });
const uploads: { name: string; size: number; type: string }[] = [];
const forbiddenCalls: string[] = [];
window.fetch = async (value, init) => {
  const { pathname } = new URL(String(value), location.origin);
  if (pathname === "/api/system/config" && init?.method === "POST") return Response.json({ code: 200, data: { role_id: 0 } });
  if (String(value) === backendPath + "/api/public/workshop-tips" && (init?.method ?? "GET") === "GET") {
    return Response.json({ code: 200, data: { items: [], version: "fixture" } });
  }
  if (pathname === "/api/access/me") return workshopFixtureAccessResponse();
  if (String(value).endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath }));
  forbiddenCalls.push(pathname); throw new Error("边界夹具拒绝未声明外部请求");
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "synthetic-access", refreshToken: "synthetic-refresh", sessionId: "boundary-session" });
useAuthStore.setState({ user: { user_id: "synthetic-boundaries", user_name: "合成账号" } as never,
  accessToken: "synthetic-access", refreshToken: "synthetic-refresh" });
api.fetchLocalConfig = async () => ({ role_id: 0 });
const forbidden = (name: string) => async () => { forbiddenCalls.push(name); throw new Error(`不应调用 ${name}`); };
workshopApi.startProfileTask = forbidden("profile");
workshopApi.startMemoryTask = forbidden("memory");
workshopApi.create = forbidden("create");
workshopApi.getTask = forbidden("task");
workshopApi.uploadAppearanceReference = async file => {
  uploads.push({ name: file.name, size: file.size, type: file.type });
  const id = Number(file.name.match(/reference-(\d)/)?.[1]);
  if (![1, 2, 3, 4].includes(id) || file.type !== "image/png") throw new Error("仅接受已声明合成 PNG");
  return { status: "ok", data: { reference: { url: `${location.origin}/boundary-media/reference-${id}.png`,
    title: `合成图 ${id}`, mime_type: "image/png" } } };
};
if (!loadDraft(localStorage, owner)) {
  const draft = createFreshDraft();
  const profile = { background: "合成背景", speech_pattern: "合成口吻", world_setting: "合成世界", extra_rules: "合成规则" };
  const candidates = { background: [profile.background], speech_pattern: [profile.speech_pattern],
    world_setting: [profile.world_setting], extra_rules: [profile.extra_rules] };
  Object.assign(draft, { name: "合成角色", sourceWork: "合成作品", stage: memoryMode ? 3 : 2,
    step2: initialFieldState(candidates), step1Result: { candidatesByField: candidates, summariesByField: candidates,
      fieldOutcomes: normalizeFieldOutcomes(candidates), queryHash: computeQueryHash({ name: "合成角色", sourceWork: "合成作品", immersion: true }),
      roleNameEn: "", baseValues: { valence: 0, arousal: .5, control: .5, trust: .5, distance: .5, boundary: .5 }, eventDeltas: [] } });
  if (memoryMode) {
    const memories: MemoryCandidate[] = Array.from({ length: 8 }, (_, index) => ({ id: `existing-${index}`,
      display_title: `已有候选 ${index + 1}`, content: `已有合成候选 ${index + 1} 的完整内容。`, kind: "memory", tags: [], confidence: 1 }));
    memories.push({ id: "generated-last", display_title: "实际新增候选", content: "既有合成新增结果的完整内容。".repeat(12) + "\n末尾内容也须可读。",
      kind: "memory", tags: ["合成标签"], confidence: 1 });
    draft.step3Result = { memoryCandidates: memories, seedTagsInitial: ["原有标签"],
      profileHash: computeProfileHash(profile), lastGeneratedMemoryId: "generated-last" };
    draft.step3.selectedMemoryIds = ["existing-0", ...(params.get("selected") === "yes" ? ["generated-last"] : [])];
    draft.step3.seedTags = ["原有标签"];
  }
  saveDraft(localStorage, draft, owner);
}
const workshopBoundaries = { snapshot: () => loadDraft(localStorage, owner),
  uploads: () => uploads, forbiddenCalls: () => forbiddenCalls };
declare global {
  interface Window { workshopBoundaries: typeof workshopBoundaries }
}
window.workshopBoundaries = workshopBoundaries;
createRoot(document.getElementById("root")!).render(<MemoryRouter initialEntries={["/workshop"]}>
  <AppConfigProvider sessionKey="boundary-session"><AccessProvider><div className="app-viewport-shell h-screen"><Routes>
    <Route path="/workshop" element={<WorkshopShell />} />
    <Route path="/roles" element={<main><h1>合成角色列表</h1><Link to="/workshop">重开工坊</Link></main>} />
  </Routes></div></AccessProvider></AppConfigProvider>
</MemoryRouter>);
