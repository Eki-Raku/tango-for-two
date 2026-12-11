import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { X } from "lucide-react";
import type { GuideStep } from "./guide-api";
import { useGuideMotion, type GuidePosition } from "./useGuideMotion";

type Props = {
  step: GuideStep; part: number; muted: boolean; error: boolean;
  onNext(): void; onStop(): void; onPause(): void; onResume(): void; onRetry(): void;
};
type Target = { element: HTMLElement; text: string; next?: string };
const visible = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
  .find(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
const anchor = (name: string) => visible('[data-guide="' + name + '"]');
function findTarget(step: GuideStep, part: number, path: string): Target | null {
  const target = (element: HTMLElement | undefined, text: string, next?: string): Target | null =>
    element ? { element, text, next } : null;
  if (path === "/profile") {
    if (step === "name") return target(anchor("profile-name") || anchor("profile-edit"), "在这里修改称呼；也可保留当前称呼。");
    if (step === "avatar") return target(visible(".avatar-crop-stage") || anchor("profile-avatar"), "上传图片，裁剪后保存。", "暂不设置");
    if (step === "timezone") return target(anchor("profile-timezone-field") || anchor("profile-timezone"), "沿用当前时区，或在这里更改。");
    if (step === "role") return target(visible('[data-destination="roles"]') || visible(".companion-menu-trigger"), "打开角色列表，创建你的角色。");
  }
  if (path === "/roles" && step === "role") return target(anchor("role-new"), "从这里创建角色。");
  if (path !== "/workshop") return null;
  if (step === "role") {
    if (part === 0) return target(anchor("role-identity"), "填写角色名和作品。", "继续");
    if (part === 1) return target(anchor("role-mode"), "远程聊天只发消息；场景互动包含动作。创建后不可更改。", "继续");
    return target(anchor("role-generate"), "点击生成角色设定。");
  }
  if (step === "profile") {
    if (part === 0) return target(visible(".workshop-profile-grid > :first-child"), "查看设定，需要时可直接修改。", "继续");
    if (part === 1) return target(anchor("role-reference"), "参考图用于生成画像，可留空。", "继续");
    return target(anchor("role-memory-choice"), "可添加原作记忆，也可不添加。");
  }
  if (step === "memories") {
    if (part === 0) return target(visible(".workshop-step3-left-header"), "点选要保留的记忆，也可全部不选。", "继续");
    if (part === 1) return target(anchor("role-intimacy"), "暂不开启可随时在能力页打开；开启后不可关闭。", "继续");
    return target(anchor("role-avatar"), "自动生成画像，也可选择暂不生成。", "继续");
  }
  return target(anchor("role-create"), "确认后创建，随后进入聊天。");
}

export function GuideSpotlight(props: Props) {
  const { step, part, muted, onPause } = props;
  const { pathname } = useLocation();
  const [target, setTarget] = useState<Target | null>(null);
  const [position, setPosition] = useState<GuidePosition | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const hole = useRef<SVGRectElement>(null);
  const outline = useRef<SVGRectElement>(null);
  const [tipHeight, setTipHeight] = useState(150);
  const targetRef = useRef<HTMLElement | null>(null);
  const id = useId().replace(/:/g, "");
  useEffect(() => {
    let frame = 0;
    let scrolled: HTMLElement | null = null;
    const measure = () => {
      frame = 0;
      const busy = visible('[data-guide-busy="true"], [role="listbox"]');
      const found = muted || busy ? null : findTarget(step, part, pathname);
      const modal = visible('[role="dialog"], [role="alertdialog"]');
      // 无关弹窗保留原交互；只跟随目标所在弹窗。
      const next = found && (!modal || modal.contains(found.element)) ? found : null;
      setHost(next?.element.closest<HTMLElement>('[role="dialog"],[role="alertdialog"]') || modal || document.body);
      if (targetRef.current !== next?.element) {
        targetRef.current = next?.element || null;
        setTarget(next);
      }
      if (!next) { setPosition(null); return; }
      if (scrolled !== next.element) {
        scrolled = next.element;
        const rect = next.element.getBoundingClientRect();
        if (rect.top < 16 || rect.bottom > innerHeight - 16) next.element.scrollIntoView({ block: "center", behavior: "instant" });
      }
      const rect = next.element.getBoundingClientRect();
      const viewport = window.visualViewport;
      const vx = viewport?.offsetLeft || 0, vy = viewport?.offsetTop || 0;
      const vw = viewport?.width || innerWidth, vh = viewport?.height || innerHeight;
      const x = Math.max(vx + 6, rect.left - 6), y = Math.max(vy + 6, rect.top - 6);
      const value = { x, y, w: Math.max(0, Math.min(vx + vw - 6, rect.right + 6) - x),
        h: Math.max(0, Math.min(vy + vh - 6, rect.bottom + 6) - y), vx, vy, vw, vh };
      setPosition(old => old && Object.keys(value).every(k => Math.abs(old[k as keyof GuidePosition] - value[k as keyof GuidePosition]) < 1) ? old : value);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const observer = new MutationObserver(records => {
      if (records.some(record => !layer.current?.contains(record.target))) schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    const resize = new ResizeObserver(schedule); resize.observe(document.documentElement);
    document.addEventListener("scroll", schedule, true); window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule); window.visualViewport?.addEventListener("scroll", schedule);
    measure();
    return () => {
      observer.disconnect(); resize.disconnect(); cancelAnimationFrame(frame);
      document.removeEventListener("scroll", schedule, true); window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule); window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [step, part, muted, pathname]);

  useLayoutEffect(() => {
    const el = layer.current;
    if (el?.isConnected && !el.matches(":popover-open")) el.showPopover?.();
  }, [host, target, position]);
  useLayoutEffect(() => {
    if (!tip.current) return;
    const observer = new ResizeObserver(() => setTipHeight(tip.current?.offsetHeight || 150));
    observer.observe(tip.current);
    return () => observer.disconnect();
  }, [host, target]);
  useEffect(() => {
    if (!target) return;
    const element = target.element;
    const original = element.getAttribute("aria-describedby");
    element.setAttribute("aria-describedby", [original, id].filter(Boolean).join(" "));
    return () => { if (original) element.setAttribute("aria-describedby", original); else element.removeAttribute("aria-describedby"); };
  }, [target, id]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || visible('[role="listbox"], [role="dialog"], [role="alertdialog"]')) return;
      if (event.key === "Escape") { event.stopImmediatePropagation(); event.preventDefault(); onPause(); }
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [onPause]);

  useGuideMotion({ layer, tip, hole, outline, position, element: target?.element, host });
  if (!host) return null;
  let left = 12, top = 12, arrow = "top", arrowOffset = 24, width = 300;
  if (position) {
    const p = position; width = Math.min(300, p.vw - 24);
    const modal = target?.element.closest('[role="dialog"],[role="alertdialog"]')?.getBoundingClientRect();
    const right = modal?.right ?? p.x + p.w, start = modal?.left ?? p.x;
    if (right + 20 + width < p.vx + p.vw - 12) { left = right + 20; top = p.y; arrow = "left"; }
    else if (start - 20 - width >= p.vx + 12) { left = start - width - 20; top = p.y; arrow = "right"; }
    else if (p.vw >= 640 && Math.max(p.x - p.vx - 28, p.vx + p.vw - p.x - p.w - 28) >= 140) {
      const spaceLeft = p.x - p.vx - 28, spaceRight = p.vx + p.vw - p.x - p.w - 28;
      width = Math.min(width, Math.max(spaceLeft, spaceRight));
      left = spaceLeft >= spaceRight ? p.x - width - 16 : p.x + p.w + 16;
      top = p.y; arrow = spaceLeft >= spaceRight ? "right" : "left";
    }
    else {
      left = Math.min(p.vx + p.vw - width - 12, Math.max(p.vx + 12, p.x));
      if (p.y >= p.vy + tipHeight + 24) { top = p.y - tipHeight - 16; arrow = "bottom"; }
      else { top = p.y + p.h + 16; arrow = "top"; }
    }
    top = Math.max(p.vy + 8, Math.min(top, p.vy + p.vh - tipHeight - 8));
    arrowOffset = arrow === "left" || arrow === "right"
      ? Math.min(tipHeight - 20, Math.max(20, p.y + Math.min(p.h / 2, 40) - top))
      : Math.min(width - 20, Math.max(20, p.x + Math.min(p.w / 2, 60) - left));
  }
  return createPortal(<div ref={layer} popover="manual" className="guide-layer">
    {target && position ? <>
      <svg className="guide-shade" aria-hidden="true">
        <defs><mask id={id + "-mask"}><rect width="100%" height="100%" fill="white" />
          <rect ref={hole} className="guide-opening" rx="8" fill="black" />
        </mask></defs>
        <rect width="100%" height="100%" fill="rgba(0,0,0,.48)" mask={"url(#" + id + "-mask)"} />
        <rect ref={outline} className="guide-outline" rx="8" />
      </svg>
      <div ref={tip} className="guide-tip" role="region" aria-label="操作引导" style={{ left, top, width }}>
        <span className={"guide-arrow guide-arrow-" + arrow} style={{ "--arrow-offset": arrowOffset + "px" } as React.CSSProperties} aria-hidden="true" />
        <button className="guide-close" aria-label="收起引导" onClick={props.onPause}><X size={16} /></button>
        <p id={id}>{target.text}</p>
        <div className="guide-tip-actions">
          <button onClick={props.onStop}>结束引导</button>
          <button className={target.next ? "guide-next" : undefined} onClick={props.onNext}>{target.next || "跳过此步"}</button>
        </div>
        {props.error && <button onClick={props.onRetry}>重试保存进度</button>}
      </div>
    </> : <div className="guide-dock">
      {muted && <button onClick={props.onResume}>继续引导</button>}
      <button onClick={props.onStop}>结束引导</button>
      <button aria-label="收起引导" onClick={props.onPause}><X size={16} /></button>
    </div>}
  </div>, host);
}
