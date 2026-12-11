import { useId } from "react";
import { T2Help } from "~/components/ui/t2-help";
import { T2Segment } from "~/components/ui/t2-segment";

export type InteractionMode = "remote" | "scene";

export function InteractionModePicker({ value, onChange, disabled = false }: {
  value: InteractionMode;
  onChange: (mode: InteractionMode) => void;
  disabled?: boolean;
}) {
  const labelId = useId();
  return <div className="interaction-mode-picker">
    <div className="flex items-center gap-1">
      <span id={labelId} className="text-sm font-medium">交流方式</span>
      <T2Help label="交流方式说明">远程聊天像互发消息；场景互动可穿插可观察的动作与场景描述。</T2Help>
    </div>
    <T2Segment value={value} onValueChange={onChange} aria-labelledby={labelId}
      options={[{ value: "remote", label: "远程聊天", disabled }, { value: "scene", label: "场景互动", disabled }]} />
    <p className="text-xs text-muted-foreground">创建后不可更改</p>
  </div>;
}
