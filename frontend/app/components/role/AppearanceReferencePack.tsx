import { FileUp, Trash2, ImagePlus, Loader2 } from "lucide-react";
import {
  type CSSProperties,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { errorUserMessage } from "~/lib/api-error";
import { T2Toast } from "~/components/ui/t2-toast";
import { T2Button } from "~/components/ui/t2-button";
import { T2FileTrigger } from "~/components/ui/t2-file-trigger";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";
import { AuthenticatedAssetImage } from "~/components/media/AuthenticatedAssetImage";
import { checkImageUpload } from "~/lib/image-upload";

import {
  type AppearanceReferenceItem,
  normalizeAppearanceReferences,
  reconcilePinnedReference,
} from "./appearanceReferencePackModel";

type Props = {
  references: readonly AppearanceReferenceItem[];
  busy: boolean;
  backendPath?: string;
  roleId?: number;
  maxReferences?: number;
  presentation?: "stack" | "gallery";
  onUploadReference: (file: File) => Promise<AppearanceReferenceItem>;
  onDeleteReference: (url: string) => void | Promise<void>;
};

const CARD_WIDTH_PX = 108;
const CARD_PEEK_PX = 32;

export default function AppearanceReferencePack({
  references,
  busy,
  backendPath,
  roleId = 0,
  maxReferences = 3,
  presentation = "stack",
  onUploadReference,
  onDeleteReference,
}: Props) {
  const captureOwner = useUiRequestOwner(roleId, backendPath);
  const capacityId = useId();
  const rootRef = useRef<HTMLElement | null>(null);
  const normalized = useMemo(
    () => normalizeAppearanceReferences(references),
    [references],
  );
  const [pinnedUrl, setPinnedUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deletingUrl, setDeletingUrl] = useState<string | null>(null);
  const [managementError, setManagementError] = useState("");
  const atLimit = normalized.length >= maxReferences;
  const interactionBusy = busy || uploading || deletingUrl !== null;

  useEffect(() => {
    setUploading(false); setDeletingUrl(null); setManagementError(""); setPinnedUrl(null);
  }, [captureOwner]);

  useEffect(() => {
    setPinnedUrl((current) => reconcilePinnedReference(current, normalized));
  }, [normalized]);

  useEffect(() => {
    if (!pinnedUrl) return undefined;

    function handleDocumentPointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) {
        setPinnedUrl(null);
        return;
      }
      const root = rootRef.current;
      const clickedCard = target.closest(".workshop-reference-pack-card");
      if (root && clickedCard && root.contains(clickedCard)) return;
      setPinnedUrl(null);
    }

    document.addEventListener("pointerdown", handleDocumentPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    };
  }, [pinnedUrl]);

  const stackWidth = normalized.length
    ? CARD_WIDTH_PX + (normalized.length - 1) * CARD_PEEK_PX
    : 0;

  function togglePinned(url: string) {
    setPinnedUrl((current) => (current === url ? null : url));
  }

  async function handleUpload(file: File) {
    if (interactionBusy || atLimit) return;
    const isCurrent = captureOwner();
    setManagementError("");
    setUploading(true);
    try {
      await checkImageUpload(file);
      if (!isCurrent()) return;
      await onUploadReference(file);
    } catch (error) {
      if (isCurrent()) setManagementError(errorUserMessage(error, "参考图上传失败，请稍后重试。"));
    } finally {
      if (isCurrent()) setUploading(false);
    }
  }

  async function handleDelete(event: React.MouseEvent, url: string) {
    event.stopPropagation();
    if (interactionBusy) return;
    const isCurrent = captureOwner();
    setManagementError("");
    setDeletingUrl(url);
    setPinnedUrl((current) => (current === url ? null : current));
    try {
      await Promise.resolve(onDeleteReference(url));
    } catch {
      if (isCurrent()) setManagementError("参考图删除失败，请稍后重试。");
    } finally {
      if (isCurrent()) setDeletingUrl(null);
    }
  }

  if (presentation === "gallery") return <section className="role-reference-gallery" aria-label="外貌参考图">
    <div className="role-reference-heading"><h4>外貌参考图 <span>可选</span></h4><span id={capacityId}>{normalized.length} / {maxReferences}</span></div>
    <div className="role-reference-grid">
      {normalized.map((reference, index) => <figure key={reference.url} className="role-reference-tile">
        <AuthenticatedAssetImage assetUrl={reference.url} backendPath={backendPath || ""}
          alt={reference.title || `外貌参考图 ${index + 1}`} />
        <figcaption>参考图 {index + 1}</figcaption>
        <T2Button variant="ghost" size="icon" className="role-reference-remove" aria-label={`删除参考图 ${index + 1}`}
          disabled={interactionBusy} onClick={event => void handleDelete(event, reference.url)}>
          {deletingUrl === reference.url ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
        </T2Button>
      </figure>)}
      {!atLimit && <T2FileTrigger label="上传外貌参考图" className="role-reference-add"
        accept="image/png,image/jpeg,image/webp" disabled={interactionBusy} busy={uploading}
        aria-describedby={capacityId} captureSelectionOwner={captureOwner} onFileSelect={file => void handleUpload(file)}
        icon={<><ImagePlus size={28} strokeWidth={1.5} aria-hidden="true" /><strong>添加参考图</strong><span>JPG · PNG · WebP</span></>}
        busyIcon={<><Loader2 size={28} className="animate-spin" aria-hidden="true" /><strong>正在上传</strong></>} />}
    </div>
    <p className="role-reference-hint">最多 {maxReferences} 张，帮助确定外貌；也可直接按角色资料生成。</p>
    {managementError && <T2Toast message={managementError} tone="error" onDismiss={() => setManagementError("")} />}
  </section>;

  return (
    <section ref={rootRef} className="workshop-reference-pack-region" aria-label="外貌参考图">
      <div className="workshop-reference-pack-scroll">
        <div className="workshop-reference-pack-row">
          <div
            className="workshop-reference-pack-stage"
            style={{ width: `${stackWidth}px` }}
            data-empty={normalized.length === 0 ? "true" : undefined}
          >
            {normalized.map((reference, index) => {
              const isPinned = pinnedUrl === reference.url;
              const cardStyle = {
                left: `${index * CARD_PEEK_PX}px`,
                "--reference-index": index,
                "--reference-z": normalized.length - index,
                "--reference-rotation": `${index % 2 === 0 ? -4 : 3}deg`,
              } as CSSProperties;
              return (
                <article
                  key={reference.url}
                  className="workshop-reference-pack-card"
                  style={cardStyle}
                  data-pinned={isPinned ? "true" : undefined}
                >
                  <T2Button
                    type="button"
                    variant="ghost"
                    className="workshop-reference-pack-open"
                    style={{ width: "100%", height: "100%", padding: 0 }}
                    aria-pressed={isPinned}
                    aria-label={`展开参考图 ${index + 1}`}
                    title={reference.title || `参考图 ${index + 1}`}
                    disabled={interactionBusy}
                    onClick={() => togglePinned(reference.url)}
                  >
                    <AuthenticatedAssetImage
                      assetUrl={reference.url}
                      backendPath={backendPath || ""}
                      alt={reference.title || `外貌参考图 ${index + 1}`}
                      loading="lazy"
                    />
                  </T2Button>
                  {reference.evidenceLabel && (
                    <span className="workshop-reference-evidence" aria-hidden="true">
                      {reference.evidenceLabel}
                    </span>
                  )}
                  <T2Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="workshop-reference-pack-delete"
                    aria-label={`删除参考图 ${index + 1}`}
                    disabled={interactionBusy}
                    onClick={(event) => void handleDelete(event, reference.url)}
                  >
                    <Trash2 className="size-[15px]" aria-hidden="true" />
                  </T2Button>
                </article>
              );
            })}
          </div>

          <T2FileTrigger
            className="workshop-reference-upload-card h-36 p-0"
            label="上传外貌参考图"
            accept="image/png,image/jpeg,image/webp"
            disabled={interactionBusy || atLimit}
            busy={uploading}
            aria-describedby={capacityId}
            icon={<FileUp className="workshop-icon size-6" aria-hidden="true" />}
            busyIcon={<FileUp className="workshop-icon size-6" aria-hidden="true" />}
            onFileSelect={file => void handleUpload(file)}
            captureSelectionOwner={captureOwner}
          />
        </div>
      </div>
      <p id={capacityId} className="mt-2 text-xs text-muted-foreground">最多保留 {maxReferences} 张参考图 · 已选 {normalized.length} 张</p>
      {managementError && (
        <p className="workshop-reference-error" role="status">
          {managementError}
        </p>
      )}
    </section>
  );
}
