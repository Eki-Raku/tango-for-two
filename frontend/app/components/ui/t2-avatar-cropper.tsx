import { useCallback, useLayoutEffect, useRef, useState } from "react";
import ReactCrop, {
  convertToPixelCrop,
  type PercentCrop,
} from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";
import { initialAvatarCrop } from "./avatarCropGeometry";

import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "~/components/ui/dialog";
import { T2Button } from "~/components/ui/t2-button";

const CARD_ASPECT = 240 / 340; // ≈0.706，卡片正面比例
const EXPORT_WIDTH = 480;
const EXPORT_HEIGHT = 680;

type T2AvatarCropperProps = {
  open: boolean;
  imageSrc: string | null;
  fileName?: string;
  exporting?: boolean;
  /** 裁剪比例，默认沿用角色卡片比例（240/340）。账号头像等场景传 1 得到正方形裁剪。 */
  aspect?: number;
  initialPlacement?: "center" | "top-left";
  /** 导出画布宽度，默认 480。 */
  exportWidth?: number;
  /** 导出画布高度，默认 680。 */
  exportHeight?: number;
  title?: string;
  description?: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: (file: File) => void;
};

export function T2AvatarCropper({
  open,
  imageSrc,
  fileName = "avatar.png",
  exporting = false,
  aspect = CARD_ASPECT,
  initialPlacement = "center",
  exportWidth = EXPORT_WIDTH,
  exportHeight = EXPORT_HEIGHT,
  title = "裁剪头像",
  description = "拖动四角节点框选要保留的区域，比例已锁定为卡片尺寸。",
  confirmLabel = "确认并上传",
  onCancel,
  onConfirm,
}: T2AvatarCropperProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const exportRequest = useRef(0);
  const [imageError, setImageError] = useState(false);
  const [crop, setCrop] = useState<PercentCrop>();
  const canExport = Boolean(crop && crop.width > 0 && crop.height > 0 && !imageError && !exporting);
  useLayoutEffect(() => {
    exportRequest.current += 1;
    setCrop(undefined);
    setImageError(false);
    return () => { exportRequest.current += 1; };
  }, [open, imageSrc, aspect, exportWidth, exportHeight, initialPlacement]);
  const handleCancel = useCallback(() => {
    if (exporting) return;
    exportRequest.current += 1;
    onCancel();
  }, [exporting, onCancel]);

  const handleImageLoad = useCallback(
    (event: React.SyntheticEvent<HTMLImageElement>) => {
      const { naturalWidth, naturalHeight } = event.currentTarget;
      if (naturalWidth > 0 && naturalHeight > 0) {
        setCrop(initialAvatarCrop(naturalWidth, naturalHeight, aspect, initialPlacement));
      }
    },
    [aspect, initialPlacement]
  );

  const handleConfirm = useCallback(async () => {
    const image = imgRef.current;
    if (!open || !canExport || !image || !crop) return;
    const request = ++exportRequest.current;

    // 选区使用原图百分比。手柄留边和视口变化不会参与导出坐标。
    const currentCrop = convertToPixelCrop(crop, image.naturalWidth, image.naturalHeight);

    const canvas = document.createElement("canvas");
    canvas.width = exportWidth;
    canvas.height = exportHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      image,
      currentCrop.x,
      currentCrop.y,
      currentCrop.width,
      currentCrop.height,
      0,
      0,
      exportWidth,
      exportHeight
    );

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    // 编码完成前可以取消；旧图片或已关闭窗口的结果不得继续确认/上传。
    if (!blob || request !== exportRequest.current) return;

    const safeName = fileName.replace(/\.[^.]+$/, "") || "avatar";
    const file = new File([blob], `${safeName}.png`, { type: "image/png" });
    onConfirm(file);
  }, [open, canExport, crop, exportWidth, exportHeight, fileName, onConfirm]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleCancel()}>
      <DialogContent presentation="themed" className="avatar-crop-dialog" showCloseButton={!exporting}>
        <DialogHeader className="pr-10 text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="avatar-crop-stage surface-muted">
          {imageError ? <p role="alert" className="p-5 text-sm text-destructive">图片读取失败，请关闭后重新选择图片。</p> : imageSrc ? (
            <ReactCrop
              ariaLabels={{
                cropArea: "裁剪区域。使用方向键移动选区，按住 Shift 加快移动。",
                nwDragHandle: "左上角调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
                nDragHandle: "上边调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
                neDragHandle: "右上角调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
                eDragHandle: "右边调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
                seDragHandle: "右下角调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
                sDragHandle: "下边调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
                swDragHandle: "左下角调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
                wDragHandle: "左边调整点。使用方向键调整裁剪范围，按住 Shift 加快调整。",
              }}
              crop={crop}
              disabled={exporting}
              onChange={(_pixelCrop, percentCrop) => setCrop(percentCrop)}
              aspect={aspect}
              minWidth={48}
              keepSelection
            >
              <img
                key={`${imageSrc}:${aspect}:${exportWidth}:${exportHeight}:${initialPlacement}`}
                ref={imgRef}
                src={imageSrc}
                alt="待裁剪头像"
                onLoad={handleImageLoad}
                onError={() => setImageError(true)}
                className="w-auto select-none"
                draggable={false}
              />
            </ReactCrop>
          ) : null}
        </div>

        <DialogFooter>
          <T2Button variant="outline" onClick={handleCancel} disabled={exporting}>
            取消
          </T2Button>
          <T2Button
            onClick={handleConfirm}
            disabled={!canExport}
          >
            {exporting ? "上传中..." : confirmLabel}
          </T2Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
