import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const rolesModule = await import("../../../../app/pages/Roles/Roles.tsx");
const rolesSource = readFileSync(
  new URL("../../../../app/pages/Roles/Roles.tsx", import.meta.url),
  "utf8",
);

test("role card accessibility state exposes only the visible face to keyboard users", () => {
  assert.equal(typeof rolesModule.getRoleCardAccessibilityState, "function");

  assert.deepEqual(rolesModule.getRoleCardAccessibilityState("阿米娅", false), {
    front: {
      ariaLabel: "查看阿米娅的角色操作",
      ariaHidden: false,
      inert: false,
      tabIndex: 0,
    },
    back: {
      ariaLabel: "阿米娅的角色操作",
      ariaHidden: true,
      inert: true,
    },
  });
  assert.deepEqual(rolesModule.getRoleCardAccessibilityState("阿米娅", true), {
    front: {
      ariaLabel: "查看阿米娅的角色操作",
      ariaHidden: true,
      inert: true,
      tabIndex: -1,
    },
    back: {
      ariaLabel: "阿米娅的角色操作",
      ariaHidden: false,
      inert: false,
    },
  });
});

test("role card focus follows the face that becomes interactive", () => {
  assert.equal(typeof rolesModule.getRoleCardFocusTarget, "function");
  assert.equal(rolesModule.getRoleCardFocusTarget(null, null), null);
  assert.deepEqual(rolesModule.getRoleCardFocusTarget(null, 7), {
    roleId: 7,
    face: "back",
  });
  assert.deepEqual(rolesModule.getRoleCardFocusTarget(7, null), {
    roleId: 7,
    face: "front",
  });
  assert.deepEqual(rolesModule.getRoleCardFocusTarget(7, 8), {
    roleId: 8,
    face: "back",
  });
});

test("role cards use the real-button Game primitive and do not make the article a nested control", () => {
  const roleArticle = rolesSource.match(/<article[\s\S]*?>/)?.[0] || "";
  assert.ok(roleArticle, "role card article should exist");
  assert.doesNotMatch(roleArticle, /onClick=/);
  assert.match(rolesSource, /<T2Button[\s\S]*?aria-controls=/);
  assert.doesNotMatch(rolesSource, /<button[\s>]/);
  assert.match(rolesSource, /role="group"/);
  assert.match(rolesSource, /aria-label=\{`翻回\$\{role\.role_name\}角色卡正面`\}/);
});

test("role card trigger is an empty overlay instead of wrapping block visual content", () => {
  const triggerStart = rolesSource.indexOf("data-role-card-front-trigger");
  assert.ok(triggerStart >= 0, "front trigger should have a stable DOM contract");
  const selfClosingEnd = rolesSource.indexOf("/>", triggerStart);
  const explicitButtonEnd = rolesSource.indexOf("</T2Button>", triggerStart);

  assert.ok(selfClosingEnd >= 0, "front trigger should be self-closing");
  assert.ok(
    explicitButtonEnd < 0 || selfClosingEnd < explicitButtonEnd,
    "front trigger must not wrap div, h3, p, or other card visuals",
  );
  assert.match(rolesSource, /data-role-card-front-visual[\s\S]*?aria-hidden="true"/);
});
