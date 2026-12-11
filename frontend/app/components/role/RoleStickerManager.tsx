import { ArrowLeft, ArrowRight, Plus, RefreshCw, Smile, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { T2Button } from "~/components/ui/t2-button";
import { T2FileTrigger } from "~/components/ui/t2-file-trigger";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { AuthenticatedAssetImage } from "~/components/media/AuthenticatedAssetImage";
import { roleApi, type RoleSticker } from "~/lib/api";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import type { T2NoticeTone } from "~/hooks/useT2Notice";
import { errorUserMessage } from "~/lib/api-error";
import { checkImageUpload } from "~/lib/image-upload";


type Props = {
  roleId: number;
  backendPath?: string;
  enabled: boolean;
  readOnly?: boolean;
  onToast: (message: string, tone?: T2NoticeTone) => void;
};

const MAX_STICKERS = 48;


export function RoleStickerManager({ roleId, backendPath, enabled, readOnly = false, onToast }: Props) {
  const captureOwner = useUiRequestOwner(roleId, backendPath, enabled);
  const [snapshot, setSnapshot] = useState<{
    owner: typeof captureOwner; items: RoleSticker[] | null; error: string;
  }>({ owner: captureOwner, items: null, error: "" });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ owner: typeof captureOwner; sticker: RoleSticker } | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const readTicket = useRef(0);
  const mutationOwner = useRef<typeof captureOwner | null>(null);
  const toastRef = useRef(onToast);
  toastRef.current = onToast;
  const currentSnapshot = snapshot.owner === captureOwner;
  const stickers = currentSnapshot ? snapshot.items ?? [] : [];
  const hasLoaded = currentSnapshot && snapshot.items !== null;
  const loadError = currentSnapshot ? snapshot.error : "";

  const refresh = useCallback(async (afterUpload = false) => {
    const isCurrent = captureOwner();
    const ticket = ++readTicket.current;
    const acceptsRead = () => isCurrent() && ticket === readTicket.current;
    setLoading(true);
    try {
      const items = await roleApi.fetchStickers(roleId, backendPath);
      if (acceptsRead()) setSnapshot({ owner: captureOwner, items, error: "" });
      return acceptsRead();
    } catch (error) {
      if (acceptsRead()) setSnapshot(previous => ({
        owner: captureOwner,
        items: previous.owner === captureOwner ? previous.items : null,
        error: `${afterUpload ? "表情包已保存，列表暂未更新。" : "表情包列表读取失败。"}${errorUserMessage(error, "请稍后重试")}，请重新读取。`,
      }));
      return false;
    } finally {
      if (acceptsRead()) setLoading(false);
    }
  }, [backendPath, captureOwner, roleId]);

  useEffect(() => {
    setSnapshot({ owner: captureOwner, items: null, error: "" });
    setBusy(false);
    setDeleteTarget(null);
    mutationOwner.current = null;
    if (!enabled || roleId <= 0) {
      setLoading(false);
      return;
    }
    void refresh();
    return () => { readTicket.current += 1; };
  }, [captureOwner, enabled, refresh, roleId]);

  const interactionBusy = readOnly || loading || busy || !hasLoaded || Boolean(loadError) || !enabled;

  function beginMutation() {
    if (interactionBusy || mutationOwner.current === captureOwner) return null;
    mutationOwner.current = captureOwner;
    setBusy(true);
    return captureOwner();
  }

  function finishMutation(isCurrent: () => boolean) {
    if (!isCurrent()) return;
    mutationOwner.current = null;
    setBusy(false);
  }

  async function handleUpload(file: File) {
    if (stickers.length >= MAX_STICKERS) return;
    const operationRoleId = roleId;
    const isCurrent = beginMutation();
    if (!isCurrent) return;
    try {
      await checkImageUpload(file, { allowGif: true });
      if (!isCurrent()) return;
      await roleApi.uploadSticker(operationRoleId, file, backendPath);
      if (!isCurrent()) return;
      toastRef.current("表情包已保存", "info");
      await refresh(true);
    } catch (error) {
      if (isCurrent()) {
        toastRef.current(errorUserMessage(error, "表情包上传失败"), "error");
      }
    } finally {
      finishMutation(isCurrent);
    }
  }

  async function moveSticker(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= stickers.length) return;
    const reordered = [...stickers];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    const operationRoleId = roleId;
    const isCurrent = beginMutation();
    if (!isCurrent) return;
    try {
      const saved = await roleApi.reorderStickers(
        operationRoleId,
        reordered.map((sticker) => sticker.id),
        backendPath,
      );
      if (isCurrent()) {
        setSnapshot({ owner: captureOwner, items: saved, error: "" });
        toastRef.current("表情包顺序已保存", "info");
      }
    } catch (error) {
      if (isCurrent()) {
        toastRef.current(errorUserMessage(error, "表情包排序失败"), "error");
      }
    } finally {
      finishMutation(isCurrent);
    }
  }

  async function handleDelete(sticker: RoleSticker) {
    const operationRoleId = roleId;
    const isCurrent = beginMutation();
    if (!isCurrent) return;
    try {
      const next = await roleApi.deleteSticker(operationRoleId, sticker.id, backendPath);
      if (isCurrent()) {
        setSnapshot({ owner: captureOwner, items: next, error: "" });
        toastRef.current("表情包已删除", "info");
      }
    } catch (error) {
      if (isCurrent()) {
        toastRef.current(errorUserMessage(error, "表情包删除失败"), "error");
      }
    } finally {
      finishMutation(isCurrent);
    }
  }

  return (
    <section className="role-sticker-library" aria-labelledby="role-stickers-title">
      <div className="role-sticker-toolbar">
        <h4 id="role-stickers-title" ref={titleRef} tabIndex={-1} className="text-sm font-medium">角色表情包</h4>
        <span className="text-xs text-muted-foreground" role="status">
          {hasLoaded ? `${stickers.length}/${MAX_STICKERS}${loadError ? " · 上次读取" : ""}` : loading ? "正在读取…" : "数量未读取"}
        </span>
      </div>
      {loadError && <p className="mt-2 text-sm text-destructive" role="alert">{loadError}</p>}
      {loadError && <T2Button type="button" variant="ghost" disabled={loading || busy || !enabled || roleId <= 0}
        onClick={() => {
          titleRef.current?.focus();
          void refresh();
        }}><RefreshCw size={16} aria-hidden="true" />{loading ? "正在读取…" : "重试"}</T2Button>}
      {hasLoaded && !stickers.length && !loadError && <p className="role-sticker-empty"><Smile size={20} aria-hidden="true" />暂无表情包</p>}
      <div className="role-sticker-grid" aria-busy={loading || busy}>
        {stickers.map((sticker, index) => (
          <article key={sticker.id} className="role-sticker-item">
            <AuthenticatedAssetImage
              assetUrl={sticker.asset_url}
              backendPath={backendPath || ""}
              alt={sticker.label || `角色表情包 ${index + 1}`}
              className="role-sticker-image"
              loading="lazy"
            />
            {!readOnly && <div className="role-sticker-order">
              <T2Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11"
                aria-label={`向前移动 ${sticker.label || index + 1}`}
                disabled={interactionBusy || index === 0}
                onClick={() => void moveSticker(index, -1)}
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
              </T2Button>
              <T2Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11"
                aria-label={`向后移动 ${sticker.label || index + 1}`}
                disabled={interactionBusy || index === stickers.length - 1}
                onClick={() => void moveSticker(index, 1)}
              >
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </T2Button>
            </div>}
            {!readOnly && <T2Button
              type="button"
              variant="ghost"
              size="icon"
              className="role-sticker-delete size-11 text-destructive"
              aria-label={`删除 ${sticker.label || `角色表情包 ${index + 1}`}`}
              disabled={interactionBusy}
              onClick={() => setDeleteTarget({ owner: captureOwner, sticker })}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </T2Button>}
          </article>
        ))}
        {!readOnly && <T2FileTrigger
          label="上传角色表情包"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="role-sticker-add"
          icon={<><Plus size={22} aria-hidden="true" /><span>添加表情</span></>}
          disabled={interactionBusy || stickers.length >= MAX_STICKERS}
          busy={loading || busy}
          onFileSelect={file => void handleUpload(file)}
          captureSelectionOwner={captureOwner}
        />}
      </div>
      {deleteTarget?.owner === captureOwner && !readOnly && <ThemedDialog open title="删除表情？"
        description={deleteTarget.sticker.label || "这张表情将从角色表情包中移除。"}
        destructiveConfirm confirmLabel="删除" confirmDisabled={interactionBusy} busy={busy}
        onClose={() => setDeleteTarget(null)} onConfirm={() => {
          setDeleteTarget(null);
          void handleDelete(deleteTarget.sticker);
        }} />}
    </section>
  );
}
