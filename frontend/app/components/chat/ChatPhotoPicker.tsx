import { T2Label } from "~/components/ui/t2-label";
import { ImagePlus, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "~/components/ui/sheet";
import { T2Button } from "~/components/ui/t2-button";
import { T2FileTrigger } from "~/components/ui/t2-file-trigger";
import { Textarea } from "~/components/ui/textarea";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { chatPhotoApi, type ChatPhoto } from "~/lib/api/user-stickers";
import { errorUserMessage } from "~/lib/api-error";
import { checkImageUpload } from "~/lib/image-upload";

/** 多图先本地预览；上传失败保留选择，晚到结果不能发送到新角色或新会话。 */
export function ChatPhotoPicker({ roleId, backendPath, disabled, onSend }: {
  roleId: number; backendPath?: string; disabled: boolean; onSend: (photo: ChatPhoto) => Promise<boolean | "quote-unavailable">;
}) {
  const captureOwner = useUiRequestOwner(roleId, backendPath);
  const [selection, setSelection] = useState<{ files: {file: File; url: string}[]; owner: typeof captureOwner } | null>(null);
  const [caption, setCaption] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  const selectionTicket = useRef(0);
  const currentSelection = selection?.owner === captureOwner ? selection : null;
  useEffect(() => {
    setSelection(null); setCaption(""); setError(""); setBusy(false); lock.current = false;
  }, [captureOwner]);
  useEffect(() => () => { selection?.files.forEach(item => URL.revokeObjectURL(item.url)); }, [selection]);
  const select = async (files: File[]) => {
    const ticket = ++selectionTicket.current;
    const ownsView = captureOwner();
    const current = () => ticket === selectionTicket.current && ownsView();
    setError(""); setCaption("");
    setSendFailed(false);
    setSelection({ files: [], owner: captureOwner });
    try {
      if (files.length < 1 || files.length > 9) throw new Error("请选择 1–9 张照片");
      for (const file of files) {
        if (!current()) return;
        await checkImageUpload(file, { maxMb: 5 });
      }
      if (current()) setSelection({ files: files.map(file => ({ file, url: URL.createObjectURL(file) })), owner: captureOwner });
    } catch (reason) {
      if (current()) setError(errorUserMessage(reason, "图片读取失败"));
    }
  };
  const close = () => { selectionTicket.current++; setSelection(null); };
  const valid = Boolean(currentSelection?.files.length);
  const [sendFailed, setSendFailed] = useState(false);
  const send = async () => {
    if (!currentSelection || !valid || disabled || lock.current || sendFailed) return;
    const current = captureOwner();
    lock.current = true; setBusy(true); setProgress(0); setError("");
    try {
      const photos: ChatPhoto[] = [];
      for (const { file } of currentSelection.files) {
        if (!current()) return;
        photos.push(await chatPhotoApi.upload(file, roleId, backendPath));
        if (!current()) return;
        setProgress(photos.length);
      }
      const accepted = await onSend({ ...photos[0], photos: photos.map(({ asset_url, mime_type }) => ({ asset_url, mime_type })), caption: caption.trim() });
      if (!current()) return;
      if (accepted === "quote-unavailable") {
        setError("引用的消息已不可用，照片仍保留，可以重新发送。");
      } else if (accepted) setSelection(null);
      else {
        setSendFailed(true);
        setError("未收到送达确认，照片仍保留。请返回聊天记录处理这条消息。");
      }
    } catch (reason) {
      if (current()) setError(errorUserMessage(reason, "照片上传失败，选择和文字已保留，请重试"));
    } finally {
      if (current()) { lock.current = false; setBusy(false); }
    }
  };
  return <>
    <T2FileTrigger label="选择照片" accept="image/jpeg,image/png,image/webp" multiple buttonRef={trigger}
      className="size-11 shrink-0 text-[var(--t2-ink-2)]" icon={<ImagePlus className="size-4" aria-hidden="true" />}
      disabled={disabled || busy} captureSelectionOwner={captureOwner} onFileSelect={file => select([file])} onFilesSelect={select} />
    <Sheet open={Boolean(currentSelection)} onOpenChange={open => { if (!open && !busy) close(); }}>
      <SheetContent side="bottom" className="chat-context-panel" showCloseButton={!busy}
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
        <SheetHeader><SheetTitle>发送照片{currentSelection ? ` · ${currentSelection.files.length} 张` : ""}</SheetTitle><SheetDescription>最多 9 张，每张不超过 5 MB，支持 JPEG、PNG、WebP。</SheetDescription></SheetHeader>
        <div className="chat-context-body space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {currentSelection?.files.map(({ url }, index) => <div key={url} className="relative">
              <img src={url} alt={`待发送照片 ${index + 1}`} className="aspect-square w-full rounded-[4px] object-cover" />
              <T2Button variant="ghost" size="icon" aria-label={`移除照片 ${index + 1}`} disabled={busy} className="absolute right-0 top-0 size-11 bg-[var(--t2-panel)]"
                onClick={() => { const files = currentSelection.files.filter((_, i) => i !== index).map(item => item.file); setSelection(files.length ? { files: files.map(file => ({ file, url: URL.createObjectURL(file) })), owner: captureOwner } : null); }}><X className="size-4" /></T2Button>
            </div>)}
          </div>
          <T2Label className="block text-sm" htmlFor="photo-caption">附加文字</T2Label>
          <Textarea id="photo-caption" value={caption} onChange={event => setCaption(event.target.value)} disabled={busy} maxLength={4000} placeholder="想一起说的话（选填）" className="min-h-20 text-base" />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <div className="chat-context-footer flex gap-3">
          <T2Button variant="ghost" className="min-h-11" disabled={busy} onClick={close}>取消</T2Button>
          <T2Button className="min-h-11 flex-1" disabled={!valid || disabled || busy || sendFailed} onClick={() => void send()}>
            {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : null}{busy ? `正在上传 ${progress}/${currentSelection?.files.length}…` : "发送照片"}
          </T2Button>
        </div>
      </SheetContent>
    </Sheet>
  </>;
}
