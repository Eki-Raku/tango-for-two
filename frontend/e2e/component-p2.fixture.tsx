import { useState } from "react";
import { createRoot } from "react-dom/client";
import AppearanceReferencePack from "../app/components/role/AppearanceReferencePack";
import { RoleStickerManager } from "../app/components/role/RoleStickerManager";
import { InterestProjectPanel } from "../app/components/role/InterestProjectPanel";
import { DeepRecallPanel } from "../app/components/role/DeepRecallPanel";
import { SharingCapabilityPanel } from "../app/components/role/SharingCapabilityPanel";
import { LifeIntensityPanel } from "../app/components/role/LifeIntensityPanel";
import { RoleWorldline } from "../app/pages/TodaySchedule/RoleWorldline";
import { T2Button } from "../app/components/ui/t2-button";
import { ThemedDialog } from "../app/components/ui/themed-dialog";
import { Sheet, SheetContent, SheetTitle, SheetDescription, SheetTrigger } from "../app/components/ui/sheet";
import { useAuthStore } from "../app/stores/authStore";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { roleApi, type RoleCalendarMonth } from "../app/lib/api";
import type { AppearanceReferenceItem } from "../app/components/role/appearanceReferencePackModel";
import "../app/app.css";

// 所有业务调用在浏览器内替换；文件只来自测试缓冲区，不上传。
const browserErrors: string[] = [];
window.addEventListener("error", event => browserErrors.push(event.message));
const usage = { calls: 0, measured_tokens: 0, unknown_calls: 0, reserved_unknown_tokens: 0 };
const states: Record<string, Record<string, unknown>> = {
  "interest-project": { enabled: true, lineage_id: "fixture", projects: ["complete", "abandon", null].map((end_reason, index) => ({
    title: ["港口人物动机梳理", "旧城地图考证", "水彩光影练习"][index], active: false, paused: false, candidate: false, end_reason,
    project: null, current_step: null, results: Array.from({ length: index === 0 ? 6 : 1 }, (_, seq) => ({
      seq, title: "核对阶段线索", summary: "已把人物卡与章节逐一对照，保留仍需核对的疑问。", date: "2026-10-01", time: "10:00", outcome: "advanced", corrected: false, review: null,
    })),
  })), waiting_for_activity: true,
    interest_usage: { calls: 3, measured_tokens: 240, unknown_calls: 1, reserved_unknown_tokens: 80, window: { since: "2026-09-25", until: "2026-10-01", days: 7 } },
    life: { reason: "budget_paused", last_outcome: null }, date: "2026-10-01", timezone: "UTC", usage },
  "deep-recall": { enabled: true, lineage_id: "fixture", date: "2026-10-01", timezone: "UTC",
    last_outcome: { state: "model_failed", at: 1 }, usage },
  "sharing-capability": { enabled: true, effective: false, reason: "quiet_hours", lineage_id: "fixture",
    frequency: "balanced", usage: { timezone: "UTC", date: "2026-10-01", items: [] } },
  "life-intensity": { intensity: "standard", lineage_id: "fixture", used: 8, limit: 8,
    local_date: "2026-10-01", reason: "daily_generation_limit", next_eligible_at: null, last_outcome: null },
};
let failNextSave = false;
let holdSaves = false;
const pendingSaves: { node: string; role: number; finish: (success: boolean) => void }[] = [];
window.fetch = async (input, init) => {
  const path = String(input);
  if (path.endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath: "https://fixture.invalid" }));
  const node = new URL(path).pathname.split("/").at(-1)!;
  if (!states[node]) throw new Error("夹具不允许未声明的 API");
  if (init?.method === "PUT") {
    if (failNextSave) { failNextSave = false; return new Response(JSON.stringify({ code: 500, msg: "模拟保存失败" })); }
    const body = JSON.parse(String(init.body));
    if (holdSaves) return new Promise<Response>(resolve => {
      pendingSaves.push({ node, role: body.role_id, finish: success => resolve(new Response(JSON.stringify(success
        ? { code: 200, data: { ...states[node], ...body } } : { code: 500, msg: "旧角色保存失败" }))) });
    });
    states[node] = { ...states[node], ...body };
  }
  return new Response(JSON.stringify({ code: 200, data: states[node] }));
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "fixture-access", sessionId: "fixture-p2" }, "https://fixture.invalid");
useAuthStore.setState({ user: { user_id: "fixture", user_name: "fixture" } as never,
  accessToken: "fixture-access", refreshToken: "fixture-refresh" });
let finishAppearance: ((success: boolean) => void) | undefined;
let finishSticker: ((success: boolean) => void) | undefined;
const appearancePending: ((success: boolean) => void)[] = [];
const stickerPending: ((success: boolean) => void)[] = [];
const appearanceFiles: string[] = [];
const stickerFiles: string[] = [];
roleApi.fetchStickers = async () => [];
roleApi.uploadSticker = (_role, file) => {
  stickerFiles.push(file.name);
  return new Promise((resolve, reject) => {
    finishSticker = success => success ? resolve({} as never) : reject(new Error("模拟表情包失败"));
    stickerPending.push(finishSticker);
  });
};
const p2 = {
  browserErrors: () => browserErrors,
  finishAppearance: (success: boolean) => finishAppearance?.(success),
  finishSticker: (success: boolean) => finishSticker?.(success),
  appearanceCount: () => appearanceFiles.length, stickerCount: () => stickerFiles.length,
  finishAppearanceAt: (index: number, success: boolean) => appearancePending[index]?.(success),
  finishStickerAt: (index: number, success: boolean) => stickerPending[index]?.(success),
  failSave: () => { failNextSave = true; },
  holdSaves: () => { holdSaves = true; },
  pendingSaves: () => pendingSaves.map(({ node, role }) => ({ node, role })),
  finishSave: (index: number, success: boolean) => pendingSaves[index]?.finish(success),
};
declare global {
  interface Window { p2: typeof p2 }
}
window.p2 = p2;
const calendar: RoleCalendarMonth = {
  role_id: 1, month: "2026-10", today: "2026-10-01", timezone_name: "UTC", status: "ready", generation_version: 1,
  current_phase: null,
  days: [{ date: "2026-10-01", entries: Array.from({ length: 12 }, (_, index) => ({
    id: index, entry_key: `entry-${index}`, calendar_ref: `entry-${index}`, entry_kind: "calendar_event",
    title: `计划 ${index + 1}`, start_date: "2026-10-01", end_date: "2026-10-01", start_time: null,
    end_time: null, activity_type: "personal", constraint_level: "soft", status: "tentative",
    note: "这是尚未发生的计划详情。".repeat(150),
  })) }],
};
const pixel = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
function Fixture() {
  const [full, setFull] = useState(false);
  const [mediaRole, setMediaRole] = useState(1);
  const [worldlineRole, setWorldlineRole] = useState(1);
  const [calendarVersion, setCalendarVersion] = useState(1);
  const activeCalendar = { ...calendar, role_id: worldlineRole, generation_version: calendarVersion };
  const [toast, setToast] = useState("");
  const [month, setMonth] = useState("2026-10");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [capabilityRole, setCapabilityRole] = useState(1);
  function uploadReference(file: File) {
    appearanceFiles.push(file.name);
    return new Promise<AppearanceReferenceItem>((resolve, reject) => {
      finishAppearance = success => success ? resolve({ url: pixel }) : reject(new Error("模拟参考图失败"));
      appearancePending.push(finishAppearance);
    });
  }
  return <main style={{ padding: 20 }}>
    <h1>P2 公共组件技术夹具</h1>
    <T2Button id="outside">外部操作</T2Button>
    <T2Button id="open-worldline-dialog" onClick={() => setDialogOpen(true)}>打开 Worldline Dialog</T2Button>
    <ThemedDialog open={dialogOpen} title="Worldline Dialog" confirmLabel="完成" onConfirm={() => setDialogOpen(false)} onClose={() => setDialogOpen(false)}>
      <div className="t2-schedule"><RoleWorldline calendar={activeCalendar} month={month} loading={false}
        onPreviousMonth={() => setMonth("2026-09")} onNextMonth={() => setMonth("2026-11")}
        onCurrentMonth={() => setMonth("2026-10")} /></div>
    </ThemedDialog>
    <Sheet><SheetTrigger asChild><T2Button>打开 Worldline Sheet</T2Button></SheetTrigger>
      <SheetContent><SheetTitle>Worldline Sheet</SheetTitle><SheetDescription>预览必须可接收指针并保留父层。</SheetDescription>
        <div className="t2-schedule"><RoleWorldline calendar={activeCalendar} month={month} loading={false}
          onPreviousMonth={() => setMonth("2026-09")} onNextMonth={() => setMonth("2026-11")}
          onCurrentMonth={() => setMonth("2026-10")} /></div>
      </SheetContent>
    </Sheet>
    <T2Button onClick={() => setMediaRole(value => value === 1 ? 2 : 1)}>切换素材角色</T2Button>
    <AppearanceReferencePack roleId={mediaRole} backendPath="https://fixture.invalid" references={full ? [{ url: pixel }] : []} busy={false} maxReferences={1}
      onUploadReference={uploadReference} onDeleteReference={() => setFull(false)} />
    <T2Button onClick={() => setFull(value => !value)}>切换参考图容量</T2Button>
    <RoleStickerManager roleId={mediaRole} enabled backendPath="https://fixture.invalid" onToast={setToast} />
    <output id="notice">{toast}</output>
    <T2Button onClick={() => setCapabilityRole(value => value === 1 ? 2 : 1)}>切换能力角色</T2Button>
    <output id="capability-role">{capabilityRole}</output>
    <div style={{ display: "grid", gap: 16 }}>
      <InterestProjectPanel roleId={capabilityRole} backendPath="https://fixture.invalid" />
      <DeepRecallPanel roleId={capabilityRole} backendPath="https://fixture.invalid" />
      <SharingCapabilityPanel roleId={capabilityRole} backendPath="https://fixture.invalid" />
      <LifeIntensityPanel roleId={capabilityRole} backendPath="https://fixture.invalid" />
    </div>
    <T2Button onClick={() => setWorldlineRole(value => value === 1 ? 2 : 1)}>切换世界线角色</T2Button>
    <T2Button onClick={() => setCalendarVersion(value => value + 1)}>刷新世界线修订</T2Button>
    <div id="scroll-parent" className="t2-schedule" style={{ height: 190, overflow: "auto", marginTop: 24, transform: "translateZ(0)" }}>
      <div style={{ height: 60 }} />
      <RoleWorldline calendar={activeCalendar} month={month} loading={false}
        onPreviousMonth={() => setMonth("2026-09")} onNextMonth={() => setMonth("2026-11")}
        onCurrentMonth={() => setMonth("2026-10")} />
      <div style={{ height: 500 }} />
    </div>
    <div style={{ height: 400 }} />
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
