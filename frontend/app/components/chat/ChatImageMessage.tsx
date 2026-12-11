import { useState } from "react";
import { AuthenticatedAssetImage } from "~/components/media/AuthenticatedAssetImage";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetTrigger } from "~/components/ui/sheet";
import { T2Button } from "~/components/ui/t2-button";
import type { StickerMessageMetadata } from "~/lib/api/chat";

/** 同条消息的照片按发送顺序展示，所有读取均保持账号私有访问。 */
export function ChatImageMessage({ image, backendPath, tabIndex }: { image: StickerMessageMetadata; backendPath: string; tabIndex?: number }) {
  const [active, setActive] = useState(0);
  const photos = image.photos || [image];
  const isPhoto = image.media_kind === "photo";
  const label = isPhoto ? "聊天照片" : image.label || "表情图片";
  return <Sheet>
    <div className={photos.length > 1 ? "grid grid-cols-2 gap-1.5" : ""}>
      {photos.map((photo, index) => <SheetTrigger key={`${photo.asset_url}:${index}`} asChild>
        <T2Button variant="ghost" size={null} className="max-w-full p-0" data-chat-row-action tabIndex={tabIndex} aria-label={`查看${label} ${index + 1}`} onClick={() => setActive(index)}>
          <AuthenticatedAssetImage assetUrl={photo.asset_url} backendPath={backendPath} alt={`${label} ${index + 1}`}
            className={photos.length > 1 ? "aspect-square w-full rounded-[4px] object-cover" : "max-h-60 max-w-full rounded-[4px] object-contain"} />
        </T2Button>
      </SheetTrigger>)}
    </div>
    <SheetContent side="bottom" className="chat-context-panel">
      <SheetHeader><SheetTitle>{label} · {active + 1}/{photos.length}</SheetTitle><SheetDescription className="sr-only">查看消息中的图片。</SheetDescription></SheetHeader>
      <div className="chat-context-body">
        <AuthenticatedAssetImage assetUrl={photos[active]?.asset_url || photos[0].asset_url} backendPath={backendPath} alt={`${label} ${active + 1}`}
          className="max-h-[60dvh] w-full object-contain" />
      </div>
      {photos.length > 1 && <div className="chat-context-footer flex justify-between gap-3">
        <T2Button variant="outline" disabled={active === 0} onClick={() => setActive(i => i - 1)}>上一张</T2Button>
        <T2Button variant="outline" disabled={active === photos.length - 1} onClick={() => setActive(i => i + 1)}>下一张</T2Button>
      </div>}
    </SheetContent>
  </Sheet>;
}
