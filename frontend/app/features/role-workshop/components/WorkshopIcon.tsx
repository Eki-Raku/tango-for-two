import type { CSSProperties } from "react";

/**
 * Workshop icon set. Listed here so TypeScript catches typos at every call
 * site instead of producing a silently-missing icon at runtime.
 *
 * All assets live in /public/icons/workshop/ and ship `stroke="currentColor"`
 * + `fill="none"` paths from lucide.
 */
export type WorkshopIconName =
  | "check"
  | "chevron-right"
  | "circle-help"
  | "eye"
  | "file-up"
  | "loader"
  | "pencil-line"
  | "plus"
  | "refresh-cw"
  | "sparkles"
  | "trash-2"
  | "x";

type Props = {
  name: WorkshopIconName;
  /** Side length in px; default 16. */
  size?: number;
  className?: string;
  style?: CSSProperties;
};

/**
 * Theme-aware workshop icon. Renders a <span> backed by a CSS mask, so the
 * visible color comes from `currentColor` of the parent and follows every
 * theme (light / dark).
 *
 * Why not <img src="*.svg">: <img> is a replaced element; the SVG document
 * inside has no CSS parent context, so `stroke="currentColor"` falls back
 * to the SVG document's default (black). That made every workshop icon
 * invisible against dark backgrounds — round-6 P1 feedback.
 */
export default function WorkshopIcon({ name, size = 16, className, style }: Props) {
  const url = `/icons/workshop/${name}.svg`;
  const merged: CSSProperties = {
    width: size,
    height: size,
    // Both syntaxes are required: Chromium/Firefox honor the unprefixed
    // properties, older WebKit (Tauri's wkwebview) needs the -webkit-* ones.
    // Using `as CSSProperties` lets TS accept the vendor keys.
    WebkitMaskImage: `url("${url}")`,
    maskImage: `url("${url}")`,
    WebkitMaskRepeat: "no-repeat",
    maskRepeat: "no-repeat",
    WebkitMaskPosition: "center",
    maskPosition: "center",
    WebkitMaskSize: "contain",
    maskSize: "contain",
    backgroundColor: "currentColor",
    ...style,
  };
  return (
    <span
      aria-hidden
      className={`workshop-icon${className ? ` ${className}` : ""}`}
      style={merged}
    />
  );
}
