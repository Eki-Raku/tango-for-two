import { useId, useRef, type ReactNode, type Ref } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { T2Button } from "./t2-button";

export type T2FileTriggerProps = {
  label: string;
  multiple?: boolean;
  onFilesSelect?: (files: File[]) => void;
  buttonRef?: Ref<HTMLButtonElement>;
  accept: string;
  onFileSelect: (file: File) => void;
  captureSelectionOwner?: () => () => boolean;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
  icon?: ReactNode;
  busyIcon?: ReactNode;
  "aria-describedby"?: string;
};

/** 只负责可键盘操作的文件选择；校验、容量和请求忙态归调用方。 */
export function T2FileTrigger({ label, multiple, onFilesSelect, buttonRef, accept, onFileSelect, captureSelectionOwner, disabled, busy, className,
  icon = <FileUp className="size-5" aria-hidden="true" />,
  busyIcon = <Loader2 className="size-5 animate-spin" aria-hidden="true" />,
  "aria-describedby": descriptionId,
}: T2FileTriggerProps) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const selectionOwner = useRef<(() => boolean) | null>(null);
  const unavailable = Boolean(disabled || busy);
  return <>
    <T2Button ref={buttonRef} type="button" variant="ghost" className={className} disabled={unavailable}
      aria-label={label} aria-describedby={descriptionId} aria-controls={inputId} aria-busy={busy || undefined}
      data-disabled={unavailable ? "true" : undefined} data-uploading={busy ? "true" : undefined}
      onClick={() => {
        if (unavailable) return;
        selectionOwner.current = captureSelectionOwner?.() ?? null;
        input.current?.click();
      }}>
      {busy ? busyIcon : icon}
    </T2Button>
    <input ref={input} id={inputId} type="file" multiple={multiple} hidden accept={accept} disabled={unavailable}
      aria-label={label} aria-describedby={descriptionId} onChange={event => {
        const files = Array.from(event.currentTarget.files || []);
        const file = files[0];
        const isCurrent = selectionOwner.current;
        selectionOwner.current = null;
        event.currentTarget.value = "";
        if (file && !unavailable && (!isCurrent || isCurrent())) {
          if (onFilesSelect) onFilesSelect(files);
          else onFileSelect(file);
        }
      }} />
  </>;
}
