import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readAppCssSource } from "../../../helpers/appCssSourceForTests.mjs";

function readSource(path) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

test("dialog and sheet overlays use Game theme backdrop tokens", () => {
  for (const file of ["../../../../app/components/ui/dialog.tsx", "../../../../app/components/ui/sheet.tsx"]) {
    const source = readSource(file);
    assert.match(source, file.endsWith("sheet.tsx") ? /<DialogOverlay\b/ : /theme-dialog-backdrop/, `${file} should use the shared dialog backdrop surface`);
    assert.doesNotMatch(source, /bg-black\/50/, `${file} should not hardcode black overlay opacity`);
  }
});

test("media and calendar primitives avoid hard-coded white or black surfaces", () => {
  const cases = [
    ["../../../../app/components/ui/calendar.tsx", /(?:hover:)?bg-white|border-white|dark:bg-white|rgba?\(/],
    ["../../../../app/components/ui/t2-avatar-cropper.tsx", /bg-black/],
  ];

  for (const [file, pattern] of cases) {
    const source = readSource(file);
    assert.doesNotMatch(source, pattern, `${file} should use semantic Game theme tokens`);
  }
});

test("button and input primitives keep motion and focus shadows tokenized", () => {
  const button = readSource("../../../../app/components/ui/t2-button.tsx");
  const input = readSource("../../../../app/components/ui/t2-input.tsx");

  assert.doesNotMatch(button, /transition-all/, "T2Button should transition explicit properties");
  assert.doesNotMatch(button, /rgba?\(|#[0-9a-fA-F]{3,8}|text-white/, "T2Button variants should use tokens");
  assert.doesNotMatch(input, /transition-all/, "T2Input should transition explicit properties");
  assert.doesNotMatch(input, /rgba?\(|#[0-9a-fA-F]{3,8}/, "T2Input focus treatment should use tokens");
});

test("feedback primitives keep motion and contrast treatment tokenized", () => {
  const badge = readSource("../../../../app/components/ui/badge.tsx");
  const toast = readSource("../../../../app/components/ui/t2-toast.tsx");

  assert.doesNotMatch(badge, /text-white|rgba?\(|#[0-9a-fA-F]{3,8}/, "Badge variants should use semantic theme tokens");
  assert.doesNotMatch(toast, /transition-all/, "Toast should transition explicit properties");
  assert.doesNotMatch(toast, /rgba?\(|#[0-9a-fA-F]{3,8}/, "Toast shadow and surface should use theme tokens");
});

test("primary controls map to the T² accent pair so text stays readable in both modes", () => {
  const theme = readAppCssSource();

  // 主操作保持语义配对；校验可读性，不冻结某一版品牌色。
  assert.match(theme, /--primary:\s*var\(--t2-accent\);\s*\n\s*--primary-foreground:\s*var\(--t2-on-accent\);/);
  const declarations = (selector) => Object.fromEntries(
    [...theme.matchAll(selector)].flatMap(([, block]) =>
      [...block.matchAll(/(--t2-[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
    ),
  );
  const light = declarations(/^\s*:root\s*\{([^}]+)\}/gm);
  const dark = { ...light, ...declarations(/^\s*\.dark\s*\{([^}]+)\}/gm) };
  const resolve = (palette, name, fallback) => {
    const value = palette[name] ?? fallback;
    assert.ok(value, `missing color token ${name}`);
    const alias = value.match(/^var\((--t2-[\w-]+)(?:,\s*(#[\da-f]{6}))?\)$/i);
    return alias ? resolve(palette, alias[1], alias[2]) : value;
  };
  const luminance = (hex) => {
    assert.match(hex, /^#[\da-f]{6}$/i);
    const rgb = hex.slice(1).match(/../g).map((v) => parseInt(v, 16) / 255)
      .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const pairs = [
    ["accent", "on-accent"], ["accent-hover", "on-accent"],
    ["accent-soft", "on-accent-soft"], ["danger", "on-danger"],
    ...["paper", "panel", "surface-soft"].flatMap((surface) =>
      ["ink", "ink-2"].map((ink) => [surface, ink])),
  ];
  for (const [mode, palette] of Object.entries({ light, dark })) {
    for (const [background, foreground] of pairs) {
      const values = [background, foreground].map((name) => luminance(resolve(palette, `--t2-${name}`)));
      const contrast = (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      assert.ok(contrast >= 4.5, `${mode} ${background}/${foreground}: ${contrast.toFixed(2)}:1`);
    }
  }
});
