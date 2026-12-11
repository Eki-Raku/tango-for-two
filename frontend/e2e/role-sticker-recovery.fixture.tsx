// 真实管理组件与受控持久层；不读取或修改用户表情。
import { createRoot } from "react-dom/client";
import { useCallback, useState } from "react";
import { RoleStickerManager } from "../app/components/role/RoleStickerManager";
import { roleApi, type RoleSticker } from "../app/lib/api";
import { setStoredAuthTokens } from "../app/lib/auth-tokens";
import { useAuthStore } from "../app/stores/authStore";
import { loadRuntimeConfig } from "../app/lib/runtime-config";
import "../app/app.css";
import "../app/pages/RoleEdit/RoleEditMedia.css";

window.fetch = async value => {
  if (String(value).endsWith("/t2-config.json")) return new Response(JSON.stringify({ backendPath: "https://synthetic.invalid" }));
  throw new Error("离线表情夹具拒绝外部请求");
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "fixture-sticker", sessionId: "fixture-sticker-session" }, "https://synthetic.invalid");
useAuthStore.setState({ user: { user_id: "synthetic-sticker" } as never });
const scenario = new URLSearchParams(location.search).get("scenario");
const image = `${location.origin}/synthetic-sticker.svg`;
const item = (id: number, role: number): RoleSticker => ({ id, asset_url: image, label: `角色${role}表情${id}`,
  source_type: "upload", source_url: "", mime_type: "image/png", size_bytes: 20, display_order: id, created_at: null });
const saved: Record<number, RoleSticker[]> = JSON.parse(localStorage.getItem("synthetic-stickers") || "null") || {
  1: scenario === "empty" ? [] : Array.from({ length: scenario === "limit" ? 48 : 2 }, (_, i) => item(i + 1, 1)), 2: [item(20, 2)],
};
const persist = () => localStorage.setItem("synthetic-stickers", JSON.stringify(saved));
const counts = { reads: 0, uploads: 0, reorders: 0, deletes: 0 };
let failNextRead = scenario === "read-failure", deferNextRead = scenario === "scope" || scenario === "scope-aba";
let pendingRead: (() => void) | undefined;
roleApi.fetchStickers = async role => {
  counts.reads += 1;
  if (failNextRead) { failNextRead = false; throw new Error("受控读取失败"); }
  const result = deferNextRead && scenario === "scope-aba" ? [item(99, role)] : [...saved[role]];
  if (deferNextRead) { deferNextRead = false; await new Promise<void>(resolve => { pendingRead = resolve; }); }
  return result;
};
roleApi.uploadSticker = async role => {
  counts.uploads += 1; const next = item(3, role); saved[role].push(next);
  persist();
  if (scenario === "upload-read-failure") failNextRead = true;
  return next;
};
roleApi.reorderStickers = async (role, ids) => {
  counts.reorders += 1; saved[role] = ids.map(id => saved[role].find(value => value.id === id)!); persist(); return [...saved[role]];
};
roleApi.deleteSticker = async (role, id) => {
  counts.deletes += 1; saved[role] = saved[role].filter(value => value.id !== id); persist(); return [...saved[role]];
};
const stickerRecovery = { counts: () => ({ ...counts }), finishRead: () => pendingRead?.() };
declare global {
  interface Window { stickerRecovery: typeof stickerRecovery }
}
window.stickerRecovery = stickerRecovery;
function Fixture() {
  const [role, setRole] = useState(1), [toasts, setToasts] = useState<string[]>([]);
  const [readOnly, setReadOnly] = useState(scenario === "read-only");
  const onToast = useCallback((message: string) => setToasts(value => [...value, message]), []);
  return <main className="mx-auto max-w-3xl p-5">
    <button onClick={() => setRole(value => value === 1 ? 2 : 1)}>切换角色</button>
    <button onClick={() => setReadOnly(value => !value)}>切换管理权限</button>
    <RoleStickerManager roleId={role} backendPath="https://synthetic.invalid" enabled readOnly={readOnly} onToast={onToast} />
    <output data-testid="toasts">{toasts.join("；")}</output>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
