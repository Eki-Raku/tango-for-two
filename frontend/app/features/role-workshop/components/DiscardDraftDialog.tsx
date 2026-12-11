import { ThemedDialog } from "~/components/ui/themed-dialog";

type Props = {
  open: boolean;
  onContinue: () => void;
  onDiscard: () => void;
  draftSummary?: string;
};

export default function DiscardDraftDialog({ open, onContinue, onDiscard, draftSummary }: Props) {
  if (!open) return null;
  return (
    <ThemedDialog
      open={open}
      title="检测到未完成的草稿"
      description={draftSummary ? `上次还有进度：${draftSummary}。继续沿用，还是放弃从头开始？` : "你之前在角色工坊有未完成的进度。继续沿用，还是放弃从头开始？"}
      confirmLabel="继续"
      cancelLabel="放弃，新建"
      onConfirm={onContinue}
      onClose={onContinue}
      onCancel={onDiscard}
    />
  );
}
