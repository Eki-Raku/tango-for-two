import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readCssSource } from "../../../helpers/appCssSourceForTests.mjs";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";

function readSource(path) {
  return readSourceFamily(new URL(path, import.meta.url), "utf8");
}

test("workshop communication mode uses the shared mode picker", () => {
  const immersionToggle = readSource("../../../../app/features/role-workshop/components/ImmersionToggle.tsx");

  assert.match(immersionToggle, /InteractionModePicker/);
  assert.doesNotMatch(immersionToggle, /<T2Input[\s\S]*?type="checkbox"/);
});

test("switch thumb is vertically centered by the shared T2Switch primitive", () => {
  const checkbox = readSource("../../../../app/components/ui/t2-checkbox.tsx");
  const source = readSource("../../../../app/components/ui/t2-switch.tsx");

  assert.match(checkbox, /variant === "switch"[\s\S]*T2Switch/);
  assert.match(source, /data-variant="switch"/);
  assert.match(source, /top-1\/2/);
  assert.match(source, /-translate-y-1\/2/);
  assert.doesNotMatch(source, /top-0\.5/);
});

test("shared dialogs default to a context-neutral cancel action", () => {
  const source = readSource("../../../../app/components/ui/themed-dialog.tsx");

  assert.match(source, /cancelLabel = "取消"/);
  assert.doesNotMatch(source, /cancelLabel = "先不打开"/);
});

test("shared dialogs do not force a decorative subtitle", () => {
  const source = readSource("../../../../app/components/ui/themed-dialog.tsx");

  assert.match(source, /description\?: string/);
  assert.match(source, /description \? <DialogDescription/);
  assert.match(source, /"aria-describedby": undefined/);
});

test("wide dialogs keep actions visible while long forms scroll internally", () => {
  const source = readSource("../../../../app/components/ui/themed-dialog.tsx");
  const styles = readCssSource(
    new URL("../../../../app/styles/t2/dialogs.css", import.meta.url),
  );

  assert.match(source, /theme-dialog-content-wide/);
  assert.match(source, /theme-dialog-actions/);
  assert.match(styles, /\.theme-dialog-content-wide[\s\S]*overflow-y: auto/);
  assert.match(
    styles,
    /\.theme-dialog-content-wide\s*\{[\s\S]*?\n\s*padding:\s*0\.25rem/,
    "wide dialog scroll content should reserve room for 3px focus rings on every edge",
  );
  assert.match(styles, /\.theme-dialog-panel-wide[\s\S]*overflow: hidden/);
});

test("shared feedback controls use explicit motion properties", () => {
  const source = readSource("../../../../app/components/ui/t2-toast.tsx");
  assert.doesNotMatch(source, /transition-all/);
});
