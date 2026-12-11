import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import test from "node:test";
import { readAppCssSource } from "../../helpers/appCssSourceForTests.mjs";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const pagesWithOperationNotices = [
  "../../../app/pages/Roles/Roles.tsx",
  "../../../app/pages/RoleEdit/RoleEdit.tsx",
  "../../../app/pages/Memory/Memory.tsx",
  "../../../app/pages/Diary/Diary.tsx",
  "../../../app/pages/Settings/Settings.tsx",
];

const featureSurfacesWithOperationNotices = [
  "../../../app/features/role-workshop/WorkshopShell.tsx",
];

function readSource(path) {
  return readSourceFamily(new URL(path, import.meta.url), "utf8");
}

function listSourceFiles(path) {
  const url = new URL(path, import.meta.url);
  const files = [];
  for (const entry of readdirSync(url)) {
    const childPath = `${path}/${entry}`;
    const childUrl = new URL(childPath, import.meta.url);
    const stat = statSync(childUrl);
    if (stat.isDirectory()) {
      files.push(...listSourceFiles(childPath));
    } else if (/\.(tsx|ts)$/.test(entry) && !/\.test\./.test(entry)) {
      files.push(childPath);
    }
  }
  return files;
}

const auditedAppSurfaces = [
  "../../../app/components/layout/MainLayout.tsx",
  "../../../app/components/navigation/CompanionNavigation.tsx",
  "../../../app/components/chat/ChatComposer.tsx",
  "../../../app/pages/Chat/Chat.tsx",
  "../../../app/pages/Roles/Roles.tsx",
  "../../../app/pages/RoleEdit/RoleEdit.tsx",
  "../../../app/pages/Settings/Settings.tsx",
  "../../../app/pages/Diary/Diary.tsx",
  "../../../app/pages/Memory/Memory.tsx",
  ...listSourceFiles("../../../app/features"),
];

test("operation notices are rendered through T2Toast instead of in-flow cards", () => {
  for (const surface of [...pagesWithOperationNotices, ...featureSurfacesWithOperationNotices]) {
    const source = readSource(surface);
    assert.match(source, /T2Toast/, `${surface} should use the shared floating toast`);
    assert.doesNotMatch(
      source,
      /\{notice\s*&&\s*\(\s*<div[\s\S]*?surface-float/,
      `${surface} must not render notice as an in-flow surface`,
    );
    assert.doesNotMatch(
      source,
      /setTimeout\(\s*(?:\(\)\s*=>\s*)?clearNotice/,
      `${surface} should let T2Toast own operation notice timing`,
    );
  }
});

test("workshop task errors are not rendered as in-flow banners", () => {
  const source = readSource("../../../app/features/role-workshop/WorkshopShell.tsx");
  assert.doesNotMatch(source, /ErrorBanner/, "WorkshopShell should not use the in-flow ErrorBanner");
  assert.doesNotMatch(
    source,
    /workshop-error-banner/,
    "workshop task failures should not be inserted into the page flow",
  );
  assert.doesNotMatch(
    source,
    /WorkshopToast/,
    "workshop should use the shared T2Toast instead of a local toast fork",
  );
});

test("role workshop feature uses Game primitives instead of raw form controls", () => {
  for (const file of listSourceFiles("../../../app/features/role-workshop")) {
    const source = readSource(file);
    assert.doesNotMatch(source, /<button[\s>]/, `${file} should use T2Button`);
    assert.doesNotMatch(source, /<input[\s>]/, `${file} should use T2Input`);
    assert.doesNotMatch(source, /<textarea[\s>]/, `${file} should use Textarea`);
    assert.doesNotMatch(source, /<select[\s>]/, `${file} should use T2Select`);
    assert.doesNotMatch(source, /<table[\s>]/, `${file} should use a shared table primitive`);
    assert.doesNotMatch(source, /<dialog[\s>]/, `${file} should use ThemedDialog`);
  }
});

test("custom capability choices retain native radio semantics, labels and disabled groups", () => {
  // 现行卡片式单选使用原生 radio；保护键盘、分组和只读语义，不冻结组件名称。
  for (const file of ["LifeIntensityPanel", "ProactivePreferencesPanel"]) {
    const source = readSource(`../../../app/components/role/${file}.tsx`);
    assert.match(source, /<fieldset[^>]*disabled=/);
    assert.match(source, /<legend>/);
    assert.match(source, /<label\b[\s\S]*<input type="radio" name=/);
    assert.match(source, /checked=\{/);
    assert.match(source, /onChange=\{/);
  }
});

test("T2Toast uses Game UI primitives for its own close action", () => {
  const source = readSource("../../../app/components/ui/t2-toast.tsx");
  assert.match(source, /T2Button/);
  assert.doesNotMatch(source, /<button[\s>]/);
  assert.doesNotMatch(source, /<svg[\s>]/);
});

test("T2Toast portals above every app overlay with readable global theme colors", () => {
  const source = readSource("../../../app/components/ui/t2-toast.tsx");
  assert.match(source, /createPortal/);
  assert.match(source, /document\.body/);
  assert.match(source, /z-\[var\(--t2-z-toast,\s*80\)\]/);
  assert.match(source, /className="t2-toast t2-motion-safe"/);
  assert.doesNotMatch(source, /z-\[60\]/);
  const styles = readFileSync(new URL("../../../app/styles/t2/controls.css", import.meta.url), "utf8");
  assert.match(styles, /\.t2-toast\s*\{[^}]*background:\s*var\(--t2-surface\);[^}]*color:\s*var\(--t2-ink\);/s);
});

test("T2Toast begins below the shared display safe area", () => {
  const styles = readFileSync(new URL("../../../app/styles/t2/controls.css", import.meta.url), "utf8");
  const dock = styles.match(/\.t2-toast-dock\s*\{[^}]*\}/gs)?.join("\n") ?? "";
  assert.match(dock, /var\(--safe-top\)/);
  assert.match(dock, /var\(--safe-left\)/);
  assert.match(dock, /var\(--safe-right\)/);
  assert.match(dock, /var\(--safe-bottom\)/);
});

test("settings navigation keeps native buttons and the selected page accessible without GSAP liquid chrome", () => {
  const source = readSource("../../../app/pages/Settings/Settings.tsx");
  assert.doesNotMatch(source, /useLiquidNavigation|SelectionInk/);
  assert.match(source, /<nav[^>]*aria-label="设置目录"/);
  assert.match(source, /<button[^>]*type="button"[^>]*aria-current=\{destination\.id === item\.id && !restricted \? "page" : undefined\}/);
  assert.match(source, /next\.set\("tab", item\.tab\)/);
  assert.match(source, /onClick=\{\(\) => navigate\(item\)\}/);
});

test("theme surfaces keep only the light dark and system preference", () => {
  const runtimeSource = readSource("../../../app/lib/runtime-config.ts");
  const layoutSource = readSource("../../../app/components/layout/MainLayout.tsx");

  assert.match(runtimeSource, /theme: "light" \| "dark" \| "system"/);
  assert.match(runtimeSource, /resolveTheme/);
  assert.doesNotMatch(runtimeSource, /ThemeStyle|isDarkOnlyThemeStyle|starlight/);
  assert.doesNotMatch(layoutSource, /themeStyle|StarlightBackdrop|MinimalNavigation/);
});

test("guide chrome follows theme tokens while the SVG mask keeps luminance semantics", () => {
  const source = readSource("../../../app/features/onboarding/GuideSpotlight.tsx");
  const styles = readFileSync(new URL("../../../app/features/onboarding/Guide.css", import.meta.url), "utf8");
  assert.match(source, /<mask[^>]*>[\s\S]*fill="white"[\s\S]*fill="black"/);
  assert.match(styles, /\.guide-tip\s*\{[^}]*background:\s*var\(--t2-panel\);[^}]*color:\s*var\(--t2-ink\)/);
  assert.match(styles, /button:focus-visible[^}]*var\(--t2-focus\)/);
});

test("audited motion stays micro and respects reduced motion", () => {
  const reducedMotionCss = readAppCssSource();
  assert.match(reducedMotionCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(reducedMotionCss, /\.t2-motion-safe/);

  for (const file of auditedAppSurfaces) {
    const source = readSource(file);
    assert.doesNotMatch(source, /transition-all/, `${file} should transition explicit properties`);
    assert.doesNotMatch(source, /duration-(?:[3-9]\d{2,}|1000)/, `${file} should keep motion between 150ms and 300ms`);
    let auditedSource = source;
    if (file === "../../../app/features/settings/ModelTrackDeck.tsx") {
      const drawerMotion = /transition=\{\s*reducedMotion\s*\?\s*\{ duration: 0 \}\s*:\s*\{\s*(height: \{ type: "spring", stiffness: 360, damping: 32, mass: 0\.85 \})/;
      const allowedSpring = source.match(drawerMotion);
      assert.ok(allowedSpring, "the model drawer should only spring its height outside reduced motion");
      assert.match(source, /matchMedia\("\(prefers-reduced-motion: reduce\)"\)/);
      assert.match(source, /addEventListener\("change", sync\)/);
      auditedSource = source.replace(allowedSpring[1], "");
    }
    assert.doesNotMatch(auditedSource, /type:\s*["']spring["']/, `${file} should use tuned micro transitions instead of spring motion`);
  }
});
