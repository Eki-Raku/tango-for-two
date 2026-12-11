import { Check } from "lucide-react";

import { T2Button } from "~/components/ui/t2-button";
import { AuthenticatedAssetImage } from "~/components/media/AuthenticatedAssetImage";

import type { VisualReference } from "../types";

type Props = {
  references: VisualReference[];
  selectedUrls: string[];
  backendPath?: string;
  status?: "loading" | "ready" | "error";
  onReload?: () => void;
  onChange: (next: string[]) => void;
};

export default function Step3StickerPicker({
  references,
  selectedUrls,
  backendPath,
  onChange,
  status,
  onReload,
}: Props) {
  const availableSelection = references.filter(item => selectedUrls.includes(item.url)).map(item => item.url);
  const selected = new Set(availableSelection);

  if (references.length === 0 && availableSelection.length === 0 && status !== "error") {
    return null;
  }

  return (
    <section className="workshop-right-rail-block" aria-labelledby="workshop-sticker-picker-title">
      <div className="flex items-center justify-between gap-3">
        <h3 id="workshop-sticker-picker-title" className="text-xs font-medium">账号表情库</h3>
        <span className="text-xs text-muted-foreground">{selected.size} / {Math.min(12, references.length)}</span>
      </div>
      {status === "loading" ? <p role="status" className="mt-2 text-xs text-muted-foreground">正在读取表情</p> : null}
      {status === "error" ? <T2Button variant="ghost" onClick={onReload}>表情未加载，重试</T2Button> : null}
      {status === "ready" && !references.length ? <p className="mt-2 text-xs text-muted-foreground">账号表情库为空</p> : null}
      {status !== "loading" && availableSelection.length < selectedUrls.length ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">部分已选表情不可用。</p>
          <T2Button variant="ghost" onClick={() => onChange(availableSelection)}>移除不可用表情</T2Button>
        </div>
      ) : null}
      <div className="mt-3 grid grid-cols-4 gap-2">
        {references.map((reference) => {
          const isSelected = selected.has(reference.url);
          return (
            <div key={reference.url} className="relative">
              <T2Button
                type="button"
                variant="ghost"
                size={null}
                disabled={!isSelected && selected.size >= 12}
                aria-pressed={isSelected}
                aria-label={`${isSelected ? "取消" : "选择"}${reference.title || "表情包"}`}
                title={reference.title || "表情包"}
                className={`relative aspect-square w-full overflow-hidden rounded-md border bg-background/45 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                  isSelected ? "border-primary/75" : "border-border/65 hover:border-primary/45"
                }`}
                onClick={() => {
                  if (isSelected) {
                    onChange(availableSelection.filter((url) => url !== reference.url));
                  } else {
                    onChange([...availableSelection, reference.url]);
                  }
                }}
              >
                <AuthenticatedAssetImage
                  assetUrl={reference.url}
                  backendPath={backendPath || ""}
                  alt=""
                  className="size-full object-cover"
                />
                {isSelected ? (
                  <span className="absolute right-1 top-1 grid size-5 place-items-center bg-[var(--t2-ink)] text-[var(--t2-paper)]">
                    <Check className="size-3" aria-hidden="true" />
                  </span>
                ) : null}
              </T2Button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
