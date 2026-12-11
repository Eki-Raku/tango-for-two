import type { ReactNode } from "react";

import type { SceneGlyphName } from "~/components/navigation/sceneTable";

/** 小实心方块点缀。 */
function dot(x: number, y: number) {
  return <rect x={x} y={y} width="8" height="8" fill="currentColor" stroke="none" />;
}

const GLYPHS: Record<SceneGlyphName, ReactNode> = {
  schedule: <><path d="M20 26H90L100 36V102H20ZM20 48H100M38 14V36M80 14V36M38 66H50M68 66H80M38 84H50" />{dot(72, 80)}</>,
  tasks: <><path d="M20 24L28 32L40 16M54 26H102M20 58L28 66L40 50M54 60H102M20 94H36M54 94H102" /></>,
  chat: (
    <>
      <path d="M12 18H78L90 30V66H40L24 80V66H12Z" />
      <path d="M98 44H108V92H96V104L82 92H50V78" />
      {dot(28, 38)}{dot(45, 38)}{dot(62, 38)}
    </>
  ),
  memory: (
    <>
      <path d="M22 32V106H86" />
      <path d="M34 18H88L100 30V94H34Z" />
      <path d="M67 40L79 52L67 64L55 52Z" fill="currentColor" />
      <path d="M46 78H88" />
    </>
  ),
  diary: (
    <>
      <path d="M20 16H90L102 28V104H20Z" />
      <path d="M36 16V104" />
      <path d="M50 42H86M50 58H86M50 74H72" />
      {dot(80, 70)}
    </>
  ),
  roles: (
    <>
      <path d="M24 22H52V50H24Z" />
      <path d="M12 98V76L24 64H52L64 76V98" />
      <path d="M74 34H96V56H74Z" />
      <path d="M68 98V82L78 72H92L104 82V98" />
      <path d="M85 12L91 18L85 24L79 18Z" fill="currentColor" />
    </>
  ),
  capabilities: (
    <>
      <path d="M16 16H52V52H16Z" />
      <path d="M68 16H96L104 24V52H68Z" />
      <path d="M16 68H52V104H24L16 96Z" />
      <rect x="68" y="68" width="36" height="36" fill="currentColor" />
    </>
  ),
  profile: (
    <>
      <path d="M12 26H96L108 38V94H12Z" />
      <path d="M26 42H52V68H26Z" />
      <path d="M64 46H94M64 60H94M26 80H94" />
      {dot(86, 30)}
    </>
  ),
  settings: (
    <>
      <path d="M16 30H104M16 60H104M16 90H104" />
      <rect x="34" y="22" width="16" height="16" fill="currentColor" />
      <rect x="72" y="52" width="16" height="16" fill="currentColor" />
      <rect x="48" y="82" width="16" height="16" fill="currentColor" />
    </>
  ),
};

/**
 * 转场中间的功能大图标（指南 G-M5）：120×120 viewBox，4px 描边，直角接头，切角，实心方块或菱形点缀。
 * 只在转场卡片里用；18px 以下的小图标继续用 lucide 。
 */
export function SceneGlyph({ name, className }: { name: SceneGlyphName; className?: string }) {
  return (
    <svg
      viewBox="0 0 120 120"
      fill="none"
      stroke="currentColor"
      strokeWidth="4"
      strokeLinejoin="miter"
      className={className}
      aria-hidden="true"
    >
      {GLYPHS[name]}
    </svg>
  );
}
