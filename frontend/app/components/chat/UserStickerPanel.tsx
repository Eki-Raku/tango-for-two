import { T2Label } from "~/components/ui/t2-label";
import { LoaderCircle, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AuthenticatedAssetImage } from "~/components/media/AuthenticatedAssetImage";
import { T2Button } from "~/components/ui/t2-button";
import { T2FileTrigger } from "~/components/ui/t2-file-trigger";
import { T2Input } from "~/components/ui/t2-input";
import { T2Segment } from "~/components/ui/t2-segment";
import { T2Toast } from "~/components/ui/t2-toast";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { useT2Notice } from "~/hooks/useT2Notice";
import { userStickerApi, type UserSticker } from "~/lib/api/user-stickers";
import { roleApi } from "~/lib/api/role";
import type { RoleSticker } from "~/lib/api/role.types";
import { errorUserMessage } from "~/lib/api-error";
import { checkImageUpload } from "~/lib/image-upload";
import { useUnsavedChanges, useUnsavedChangesScope } from "~/components/transition/UnsavedChangesProvider";

type StickerLibraryTab = "account" | "role";

type Props = {
  roleId: number;
  backendPath?: string;
  canViewAccount?: boolean;
  canViewRole?: boolean;
  canManage: boolean;
  canSend: boolean;
  onSelect: (sticker: UserSticker | RoleSticker) => void;
  onClose: () => void;
};
const MAX_STICKERS = 48;

export function UserStickerPanel({
  roleId,
  backendPath,
  canViewAccount = true,
  canViewRole = false,
  canManage,
  canSend,
  onSelect,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLElement | null>(null);
  const captureOwner = useUiRequestOwner(roleId, backendPath);
  const defaultTab: StickerLibraryTab = canViewAccount ? "account" : "role";
  const [libraryTab, setLibraryTab] = useState<StickerLibraryTab>(defaultTab);
  const activeTab: StickerLibraryTab =
    libraryTab === "role" && canViewRole ? "role" : canViewAccount ? "account" : "role";
  const [snapshot, setSnapshot] = useState<{
    owner: typeof captureOwner; items: UserSticker[] | null; error: string;
  }>({ owner: captureOwner, items: null, error: "" });
  const [roleSnapshot, setRoleSnapshot] = useState<{
    owner: typeof captureOwner; items: RoleSticker[] | null; error: string;
  }>({ owner: captureOwner, items: null, error: "" });
  const [loading, setLoading] = useState(false);
  const [roleLoading, setRoleLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const mutationOwner = useRef<typeof captureOwner | null>(null);
  const readTicket = useRef(0);
  const roleReadTicket = useRef(0);
  const [manageRequested, setManaging] = useState(false);
  const managing = activeTab === "account" && canManage && manageRequested;
  const [editing, setEditing] = useState<{ id: number; label: string; initialLabel: string } | null>(null);
  const { guardAction } = useUnsavedChanges();
  const editingDirty = Boolean(managing && editing && editing.label !== editing.initialLabel);
  useUnsavedChangesScope({
    active: editingDirty,
    saving: busy,
    onDiscard: () => setEditing(null),
  });
  const { notice, pushNotice, clearNotice } = useT2Notice();
  const ownsSnapshot = snapshot.owner === captureOwner;
  const items = ownsSnapshot ? snapshot.items ?? [] : [];
  const loadError = ownsSnapshot ? snapshot.error : "";
  const hasLoaded = ownsSnapshot && snapshot.items !== null;
  const ownsRoleSnapshot = roleSnapshot.owner === captureOwner;
  const roleItems = ownsRoleSnapshot ? roleSnapshot.items ?? [] : [];
  const roleLoadError = ownsRoleSnapshot ? roleSnapshot.error : "";
  const hasRoleLoaded = ownsRoleSnapshot && roleSnapshot.items !== null;
  const unavailable = activeTab === "account"
    ? (busy || loading || !hasLoaded || Boolean(loadError))
    : (busy || roleLoading || !hasRoleLoaded || Boolean(roleLoadError));

  useEffect(() => {
    if (!canManage) { setManaging(false); setEditing(null); }
  }, [canManage]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const anchor = panel?.parentElement;
    if (!panel || !anchor) return;
    const main = anchor.closest("main");
    const viewport = window.visualViewport;
    const resize = () => {
      const contentTop = main
        ? main.getBoundingClientRect().top + parseFloat(getComputedStyle(main).paddingTop)
        : 0;
      const top = Math.max(viewport?.offsetTop ?? 0, contentTop) + 8;
      const available = Math.max(0, anchor.getBoundingClientRect().top - top - 8);
      panel.style.setProperty("--sticker-panel-height", `${Math.min(360, available)}px`);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(anchor);
    if (main) observer.observe(main);
    window.addEventListener("resize", resize);
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!canViewAccount) return;
    const ownsView = captureOwner();
    const ticket = ++readTicket.current;
    const current = () => ownsView() && ticket === readTicket.current;
    setLoading(true);
    try {
      const next = await userStickerApi.list(backendPath);
      if (current()) setSnapshot({ owner: captureOwner, items: next, error: "" });
    } catch (error) {
      if (current()) setSnapshot(previous => ({ owner: captureOwner,
        items: previous.owner === captureOwner ? previous.items : null,
        error: errorUserMessage(error, "我的表情暂时无法读取"),
      }));
    } finally {
      if (current()) setLoading(false);
    }
  }, [backendPath, canViewAccount, captureOwner]);

  const refreshRoleStickers = useCallback(async () => {
    if (!canViewRole || !roleId) return;
    const ownsView = captureOwner();
    const ticket = ++roleReadTicket.current;
    const current = () => ownsView() && ticket === roleReadTicket.current;
    setRoleLoading(true);
    try {
      const next = await roleApi.fetchStickers(roleId, backendPath);
      if (current()) setRoleSnapshot({ owner: captureOwner, items: next, error: "" });
    } catch (error) {
      if (current()) setRoleSnapshot(previous => ({ owner: captureOwner,
        items: previous.owner === captureOwner ? previous.items : null,
        error: errorUserMessage(error, "角色表情暂时无法读取"),
      }));
    } finally {
      if (current()) setRoleLoading(false);
    }
  }, [backendPath, canViewRole, captureOwner, roleId]);

  useEffect(() => {
    setSnapshot({ owner: captureOwner, items: null, error: "" });
    setRoleSnapshot({ owner: captureOwner, items: null, error: "" });
    mutationOwner.current = null;
    setBusy(false);
    setManaging(false);
    setEditing(null);
    clearNotice();
    if (canViewAccount) void refresh();
    if (canViewRole) void refreshRoleStickers();
    return () => { readTicket.current += 1; roleReadTicket.current += 1; };
  }, [canViewAccount, canViewRole, captureOwner, clearNotice, refresh, refreshRoleStickers]);

  async function mutate(action: () => Promise<UserSticker | null>, operation: "add" | "rename" | "remove", id?: number) {
    if (!canManage || unavailable || mutationOwner.current === captureOwner) return;
    mutationOwner.current = captureOwner;
    const current = captureOwner();
    readTicket.current += 1;
    setBusy(true);
    clearNotice();
    try {
      const saved = await action();
      if (!current()) return;
      setSnapshot(previous => {
        const prior = previous.owner === captureOwner ? previous.items ?? [] : [];
        const next = operation === "remove" ? prior.filter(item => item.id !== id)
          : saved ? (prior.some(item => item.id === saved.id)
            ? prior.map(item => item.id === saved.id ? saved : item) : [...prior, saved]) : prior;
        return { owner: captureOwner, items: next, error: "" };
      });
      setEditing(null);
      pushNotice(operation === "remove" ? "已从我的表情移除，已发送记录仍保留"
        : operation === "rename" ? "表情名称已保存" : "已添加到我的表情，所有角色聊天均可使用");
    } catch (error) {
      if (current()) pushNotice(`${errorUserMessage(error, "表情操作未完成")}。可重新读取确认结果。`, "error");
    } finally {
      if (current()) { mutationOwner.current = null; setBusy(false); }
    }
  }

  const activeItems = activeTab === "account" ? items : roleItems;
  const activeLoading = activeTab === "account" ? loading : roleLoading;
  const activeError = activeTab === "account" ? loadError : roleLoadError;
  const activeLoaded = activeTab === "account" ? hasLoaded : hasRoleLoaded;
  const refreshActive = () => (activeTab === "account" ? refresh() : refreshRoleStickers());

  return <section ref={panelRef} className="chat-sticker-panel overflow-y-auto p-3"
    aria-label={activeTab === "account" ? "我的表情" : "角色表情"} aria-busy={activeLoading || busy}>
    <div className="mb-2 flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        {canViewAccount && canViewRole ? (
          <T2Segment<StickerLibraryTab>
            aria-label="表情库分类"
            value={activeTab}
            onValueChange={next => void guardAction(editingDirty, () => {
              setLibraryTab(next);
              setManaging(false);
              setEditing(null);
            })}
            options={[
              { value: "account", label: "我的表情" },
              { value: "role", label: "角色表情" },
            ]}
          />
        ) : (
          <h3 className="text-sm font-medium">{activeTab === "account" ? "我的表情" : "角色表情"}</h3>
        )}
      </div>
      <div className="flex items-center gap-1">
        <span className="min-w-[5ch] text-right text-xs tabular-nums text-muted-foreground">{activeLoaded ? `${activeItems.length}/${MAX_STICKERS}` : ""}</span>
        {activeTab === "account" && canManage && <T2FileTrigger label="添加我的表情" accept="image/png,image/jpeg,image/webp,image/gif"
          disabled={unavailable || items.length >= MAX_STICKERS} busy={busy}
          captureSelectionOwner={captureOwner} onFileSelect={file => {
            const current = captureOwner();
            void mutate(async () => {
              await checkImageUpload(file, { maxMb: 5, allowGif: true });
              return current() ? userStickerApi.upload(file, backendPath) : null;
            }, "add");
          }} />}
        {activeTab === "account" && canManage && <T2Button size="sm" variant="ghost" disabled={busy} onClick={() => void guardAction(editingDirty, () => { setManaging(value => !value); setEditing(null); })}>
          {managing ? "完成管理" : "管理"}
        </T2Button>}
        <T2Button size="icon" variant="ghost" aria-label="返回聊天" onClick={() => void guardAction(editingDirty, onClose)}><X aria-hidden="true" /></T2Button>
      </div>
    </div>
    <p className="mb-2 text-xs text-muted-foreground">
      {activeTab === "account"
        ? "账号共用，发送给当前角色。PNG、JPEG、WebP、GIF，每张不超过 5 MB。"
        : "当前角色的专属表情库，可在角色资料页管理。"}
    </p>
    <T2Toast message={notice.message} tone={notice.tone} onDismiss={clearNotice} />
    {activeLoading ? <div role="status" className="flex h-16 items-center justify-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />{activeTab === "account" ? "正在读取我的表情…" : "正在读取角色表情…"}</div> : null}
    {activeError ? <p role="alert" className="text-sm text-destructive">{activeError}</p> : null}
    <T2Button size="sm" variant="ghost" disabled={activeLoading || busy} onClick={() => void refreshActive()}>
      {activeError ? (activeTab === "account" ? "重试读取我的表情" : "重试读取角色表情") : (activeTab === "account" ? "重新读取我的表情" : "重新读取角色表情")}
    </T2Button>
    {activeLoaded && !activeItems.length && !activeError ? <p className="py-4 text-center text-sm text-muted-foreground">
      {activeTab === "account" ? "暂无表情包" : "暂无角色表情"}
    </p> : null}
    <div className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-6">
      {activeItems.map((item, index) => <article key={`${activeTab}-${item.id}`} className="min-w-0">
        <T2Button variant="ghost" size={null} className="aspect-square w-full overflow-hidden p-1"
          disabled={unavailable || (!managing && !canSend)} aria-label={managing ? `编辑${item.label || `表情${index + 1}`}` : `发送${item.label || `表情${index + 1}`}`}
          onClick={() => managing && activeTab === "account"
            ? void guardAction(editingDirty && editing?.id !== item.id, () => setEditing({ id: item.id, label: item.label, initialLabel: item.label }))
            : canSend && onSelect(item)}>
          <AuthenticatedAssetImage assetUrl={item.asset_url} backendPath={backendPath || ""} alt="" className="size-full object-contain" />
        </T2Button>
        <p className="truncate text-center text-xs text-muted-foreground">{item.label || `表情${index + 1}`}</p>
        {managing && activeTab === "account" ? <div className="mt-1 flex justify-center">
          <T2Button size="sm" variant="ghost" disabled={unavailable} aria-label={`删除${item.label || `表情${index + 1}`}`}
            onClick={() => void mutate(() => userStickerApi.remove(item.id, backendPath), "remove", item.id)}>
            <Trash2 aria-hidden="true" />删除
          </T2Button>
        </div> : null}
      </article>)}
    </div>
    {managing && activeTab === "account" && editing ? <form className="mt-3 flex items-end gap-2" onSubmit={event => {
      event.preventDefault();
      void mutate(() => userStickerApi.rename(editing.id, editing.label, backendPath), "rename");
    }}>
      <T2Label className="min-w-0 flex-1 text-xs">表情名称
        <T2Input value={editing.label} maxLength={120} disabled={unavailable}
          onChange={event => setEditing({ ...editing, label: event.target.value })} />
      </T2Label>
      <T2Button type="submit" size="sm" disabled={unavailable}>保存名称</T2Button>
    </form> : null}
  </section>;
}
