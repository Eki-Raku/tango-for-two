import { ArrowRight, Compass, RotateCcw } from "lucide-react";
import { T2Button } from "~/components/ui/t2-button";
import { useGuide } from "./GuideProvider";

export function GuideMenuEntry({ onSelect }: { onSelect: () => void }) {
  const guide = useGuide();
  if (guide?.state?.version !== 2 || guide.state.status !== "active") return null;
  return <button type="button" className="guide-menu-entry" onClick={() => { onSelect(); guide.openGuide(); }}>
    <Compass aria-hidden="true" /><span>继续引导</span><ArrowRight aria-hidden="true" />
  </button>;
}

export function GuideSettings() {
  const guide = useGuide();
  const statusLabel = guide?.state?.status === "completed"
    ? "已完成入场引导"
    : guide?.state?.status === "active"
      ? "正在进行入场引导"
      : "可随时重新进入操作引导";
  return <div className="guide-settings">
    <div className="guide-settings-meta">
      <strong>入场交互引导</strong>
      <p>{statusLabel}</p>
    </div>
    <div className="guide-settings-actions">
      <T2Button disabled={!guide} onClick={() => guide?.replay()}><RotateCcw aria-hidden="true" />重新体验</T2Button>
      {guide?.state?.status === "active" && <T2Button variant="ghost" onClick={guide.openGuide}>继续引导</T2Button>}
      {guide?.error && <T2Button variant="ghost" onClick={guide.retry}>重试保存进度</T2Button>}
    </div>
  </div>;
}
