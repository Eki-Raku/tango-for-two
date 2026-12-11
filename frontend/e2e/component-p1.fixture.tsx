import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ThemedDialog } from "../app/components/ui/themed-dialog";
import { Sheet, SheetContent, SheetTitle, SheetDescription, SheetTrigger } from "../app/components/ui/sheet";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "../app/components/ui/dialog";
import { T2Button } from "../app/components/ui/t2-button";
import { T2Input } from "../app/components/ui/t2-input";
import { T2Label } from "../app/components/ui/t2-label";
import { T2Checkbox } from "../app/components/ui/t2-checkbox";
import { Textarea } from "../app/components/ui/textarea";
import { T2Select } from "../app/components/ui/t2-select";
import { ProfileTimezoneField } from "../app/pages/Profile/ProfileTimezoneField";
import { RoleStickerManager } from "../app/components/role/RoleStickerManager";
import { T2Toast } from "../app/components/ui/t2-toast";
import { useT2Notice } from "../app/hooks/useT2Notice";
import { roleApi } from "../app/lib/api";
import { getStoredAuthTokens, setStoredAuthTokens } from "../app/lib/auth-tokens";
import { getRuntimeConfig, loadRuntimeConfig } from "../app/lib/runtime-config";
import { useAuthStore } from "../app/stores/authStore";
import "../app/app.css";

// 仅内存 API 替身；不连接业务服务器或读取用户凭据。
await loadRuntimeConfig();
let finishUpload: (() => void) | undefined;
let failUpload: (() => void) | undefined;
let fetches = 0;
let uploads = 0;
roleApi.fetchStickers = async () => { fetches++; return []; };
roleApi.uploadSticker = () => new Promise((resolve, reject) => {
  uploads++;
  finishUpload = () => resolve({} as never);
  failUpload = () => reject(new Error("模拟上传失败"));
});
function authenticate(sessionId: string, accountId = "fixture-owner") {
  setStoredAuthTokens({ accessToken: "fixture-access", sessionId }, getRuntimeConfig().backendPath);
  useAuthStore.setState({ user: { user_id: accountId, user_name: "fixture" } as never,
    accessToken: "fixture-access", refreshToken: "fixture-refresh" });
}
authenticate("fixture-session-a");
const p1 = {
  finishUpload: () => finishUpload?.(), failUpload: () => failUpload?.(),
  fetches: () => fetches, uploads: () => uploads, session: authenticate,
  sessionScope: () => ({ backend: getRuntimeConfig().backendPath, session: getStoredAuthTokens().sessionId }),
};
declare global {
  interface Window { p1: typeof p1 }
}
window.p1 = p1;
function Fixture() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [longForm, setLongForm] = useState(false);
  const [bareOpen, setBareOpen] = useState(false);
  const [timezone, setTimezone] = useState("US/Eastern");
  const [changes, setChanges] = useState(0);
  const [selection, setSelection] = useState("none");
  const [backend, setBackend] = useState("https://fixture.invalid");
  const [role, setRole] = useState(101);
  const [mounted, setMounted] = useState(true);
  const [checked, setChecked] = useState(false);
  const { notice, pushNotice, clearNotice } = useT2Notice();
  return <main style={{ padding: 24 }}>
    <h1>P1 公共组件技术夹具</h1>
    <section id="hit-area" className="mx-auto my-4 grid max-w-lg gap-3">
      <T2Label htmlFor="hit-input"><span id="input-title">称呼</span></T2Label>
      <T2Input id="hit-input" />
      <T2Label><span id="textarea-title">简介</span><Textarea id="hit-textarea" /></T2Label>
      <T2Label htmlFor="hit-select"><span id="select-title">显示范围</span></T2Label>
      <T2Select id="hit-select" value={selection} onValueChange={setSelection} options={[{value:"none",label:"未填写"},{value:"second",label:"第二项"}]} />
      <T2Label className="flex items-center gap-3"><T2Checkbox id="hit-check" checked={checked} onCheckedChange={setChecked}/><span id="check-title">跟随时区</span><T2Button id="label-help" onClick={() => pushNotice("帮助已打开")}>说明</T2Button></T2Label>
    </section>
    <T2Button id="outside">外部</T2Button>
    <T2Select aria-label="独立单选" value={selection} onValueChange={setSelection}
      options={[{ value: "none", label: "未填写" }, { value: "second", label: "第二项" }]} />
    <T2Button id="open" onClick={() => setOpen(true)}>打开弹窗</T2Button>
    <T2Button id="bare" onClick={() => setBareOpen(true)}>打开无说明</T2Button>
    <Sheet><SheetTrigger asChild><T2Button>打开 Sheet</T2Button></SheetTrigger>
      <SheetContent><SheetTitle>外层 Sheet</SheetTitle><SheetDescription>嵌套焦点测试</SheetDescription>
        <T2Button id="nested" onClick={() => setOpen(true)}>打开确认</T2Button>
        <Dialog><DialogTrigger asChild><T2Button id="nested-default">打开默认确认</T2Button></DialogTrigger>
          <DialogContent><DialogTitle>默认确认</DialogTitle><DialogDescription>遮罩必须覆盖外层面板</DialogDescription>
            <T2Input aria-label="默认弹窗输入" />
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
    <ThemedDialog open={open} busy={busy} size="wide" title="确认操作" description="键盘与移动端测试"
      confirmLabel="切换 busy" onConfirm={() => setBusy(true)} onClose={() => setOpen(false)}>
      <T2Input aria-label="弹窗输入" />
      <T2Button onClick={() => setBusy(value => !value)}>切换请求状态</T2Button>
      <T2Button onClick={() => setLongForm(value => !value)}>切换长内容</T2Button>
      <ProfileTimezoneField value={timezone} onChange={value => { setTimezone(value); setChanges(n => n + 1); }} />
      <T2Select aria-label="普通单选" value={selection} onValueChange={setSelection}
        options={[{ value: "none", label: "未填写" }, { value: "disabled", label: "禁用项", disabled: true }, { value: "second", label: "第二项" }]} />
      {longForm && <div style={{ height: 1800 }}>长表单回归材料</div>}
    </ThemedDialog>
    <ThemedDialog open={bareOpen} title="无说明确认" confirmLabel="关闭" onConfirm={() => setBareOpen(false)} onClose={() => setBareOpen(false)} />
    <output id="value">{timezone}</output><output id="changes">{changes}</output>
    <output id="selection">{selection}</output>
    <T2Button onClick={() => setRole(value => value === 101 ? 102 : 101)}>切换角色</T2Button>
    <T2Button onClick={() => setBackend(value => value === "https://fixture.invalid"
      ? "https://fixture-b.invalid" : "https://fixture.invalid")}>切换后端</T2Button>
    <T2Button onClick={() => setMounted(value => !value)}>切换挂载</T2Button>
    {mounted && <RoleStickerManager roleId={role} backendPath={backend} enabled onToast={pushNotice} />}
    <T2Toast message={notice.message} tone={notice.tone} onDismiss={clearNotice} durationMs={0} />
    <div style={{ height: 1500 }} />
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
