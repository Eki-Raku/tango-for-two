import { InteractionModePicker } from "~/components/role/InteractionModePicker";

type Props = { on: boolean; onChange: (next: boolean) => void; disabled?: boolean };

export default function ImmersionToggle({ on, onChange, disabled }: Props) {
  return <InteractionModePicker disabled={disabled} value={on ? "remote" : "scene"} onChange={mode => onChange(mode === "remote")} />;
}
