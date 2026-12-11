import { ThemedDialog } from "~/components/ui/themed-dialog";

type Props = {
  open: boolean;
  message: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
};

export default function ReturnGuardDialog({ open, message, confirmLabel = "确认重置", onCancel, onConfirm }: Props) {
  if (!open) return null;
  return (
    <ThemedDialog
      open={open}
      title="需要确认"
      description={message}
      confirmLabel={confirmLabel}
      cancelLabel="取消"
      onConfirm={onConfirm}
      onClose={onCancel}
    />
  );
}
