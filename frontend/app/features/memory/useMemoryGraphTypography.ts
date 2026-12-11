import { useLayoutEffect, useState, type RefObject } from "react";
import { defaultGraphTypography, type GraphTypography } from "./memoryGraphGeometry";

/** 随实际 rem、字体加载及主题变化重测，覆盖放大文字后的避碰布局。 */
export function useMemoryGraphTypography(stageRef: RefObject<HTMLDivElement | null>): GraphTypography {
  const [typography, setTypography] = useState(defaultGraphTypography);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const probe = document.createElement("span");
    probe.className = "text-sm font-medium";
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
    probe.textContent = "记忆 Aa";
    stage.append(probe);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    let measuredFont = "";
    const measure = () => {
      if (!context) return;
      const style = getComputedStyle(probe);
      const fontSize = parseFloat(style.fontSize);
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const signature = `${context.font}:${context.measureText("记忆 Aa宽窄MWil").width}`;
      if (signature === measuredFont) return;
      measuredFont = signature;
      setTypography({ fontSize, fontFamily: style.fontFamily, measure: (text) => context.measureText(text).width });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(probe);
    document.fonts.addEventListener("loadingdone", measure);
    return () => { observer.disconnect(); document.fonts.removeEventListener("loadingdone", measure); probe.remove(); };
  }, [stageRef]);
  return typography;
}
