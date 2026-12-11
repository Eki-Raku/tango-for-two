import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const read = path => readFileSync(new URL(`../../../../app/${path}`, import.meta.url), "utf8");

test("themed dialogs reuse the Radix foundation instead of manual focus and dismissal", () => {
  const themed = read("components/ui/themed-dialog.tsx");
  assert.match(themed, /<Dialog\b/);
  assert.match(themed, /<DialogContent\b/);
  assert.match(read("components/ui/dialog.tsx"), /DialogPrimitive\.Content/);
  assert.match(read("components/ui/sheet.tsx"), /<DialogOverlay\b/);
  assert.doesNotMatch(themed, /addEventListener|createPortal|querySelectorAll|document\.body\.style/);
});

test("generic modal styles belong to public UI, not workshop CSS", () => {
  assert.doesNotMatch(read("styles/components-workshop-parts/progress-and-role-status.css"), /\.theme-dialog-(?:backdrop|panel)/);
  assert.match(read("styles/t2/dialogs.css"), /\.theme-dialog-backdrop/);
  assert.match(read("app-parts/base.css"), /styles\/t2\/dialogs\.css/);
});

test("Profile owns the timezone catalog while the public combobox owns selection interaction", () => {
  const profile = read("pages/Profile/ProfileTimezoneField.tsx");
  assert.match(profile, /<T2Combobox/);
  assert.match(profile, /searchTimezoneOptions/);
  assert.doesNotMatch(profile, /addEventListener|role="(?:combobox|listbox)"|createPortal/);
  assert.doesNotMatch(read("components/ui/t2-combobox.tsx"), /timezoneCatalog|pages\/Profile|title=/);
});
