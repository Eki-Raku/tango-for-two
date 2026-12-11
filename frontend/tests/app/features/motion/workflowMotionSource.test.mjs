import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflowSource = readFileSync(new URL("../../../../app/features/motion/useWorkflowMotion.ts", import.meta.url), "utf8");
const mainLayoutSource = readFileSync(new URL("../../../../app/components/layout/MainLayout.tsx", import.meta.url), "utf8");
const rolesSource = readFileSync(new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url), "utf8");
const workshopShellSource = readFileSync(new URL("../../../../app/features/role-workshop/WorkshopShell.tsx", import.meta.url), "utf8");

test("workflow motion uses Web Animations API without GSAP or blur filters and respects reduced motion", () => {
  assert.doesNotMatch(workflowSource, /gsap/);
  assert.doesNotMatch(workflowSource, /filter.*blur/);
  assert.match(workflowSource, /el\.animate\(/);
  assert.match(workflowSource, /prefers-reduced-motion/);
  assert.match(workflowSource, /\.cancel\(\)/);
});

test("workflow motion exposes explicit business phases and DOM contract", () => {
  assert.match(workflowSource, /app-enter/);
  assert.match(workflowSource, /role-select/);
  assert.match(workflowSource, /workshop-step/);
  assert.match(workflowSource, /async-complete/);
  assert.match(workflowSource, /data-workflow-motion/);
  assert.match(workflowSource, /data-workflow-phase/);
});

test("protected app and role selection use workflow motion while workshop reports scene readiness", () => {
  assert.match(mainLayoutSource, /useWorkflowMotion/);
  assert.match(mainLayoutSource, /data-workflow-phase="app-enter"/);
  assert.match(rolesSource, /useWorkflowMotion/);
  assert.match(rolesSource, /data-workflow-phase="role-select"/);
  assert.match(workshopShellSource, /useSceneNavigate/);
  assert.match(workshopShellSource, /<SceneReady state="pending"/);
  assert.match(workshopShellSource, /<SceneReady state="ready"/);
  assert.match(workshopShellSource, /data-workflow-phase=\{draft\.stage === 3 \? "async-complete" : "workshop-step"\}/);
});

test("role selection motion does not replay for background data refreshes", () => {
  assert.match(
    rolesSource,
    /useWorkflowMotion\(roleWorkflowRef, "role-select", \[runtime\.roleId\], true\)/,
  );
  assert.match(mainLayoutSource, /useWorkflowMotion\(workflowRef, "app-enter", \[\], true\)/);
  assert.doesNotMatch(rolesSource, /useWorkflowMotion\([^\n]*refreshing/);
  assert.doesNotMatch(
    rolesSource,
    /data-workflow-phase="role-select"[^>]*initial=\{\{\s*opacity:\s*0\s*\}\}/,
  );
});
