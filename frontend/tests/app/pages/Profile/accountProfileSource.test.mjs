import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { accessPathPermission } from "../../../../app/features/access/accessPolicy.ts";
import { nativeGamePermission } from "../../../../app/features/access/nativeGameAccess.ts";
import { readApiSource } from "../../../helpers/apiSourceForTests.mjs";


const routesSource = readFileSync(new URL("../../../../app/routes.ts", import.meta.url), "utf8");
const mainLayoutSource = readFileSync(new URL("../../../../app/components/navigation/CompanionNavigation.tsx", import.meta.url), "utf8");
const sceneTableSource = readFileSync(new URL("../../../../app/components/navigation/sceneTable.ts", import.meta.url), "utf8");
const profileUrl = new URL("../../../../app/pages/Profile/Profile.tsx", import.meta.url);
const apiSource = readApiSource();

test("app exposes a profile route and main navigation account entry", () => {
  assert.match(routesSource, /route\("profile",\s*"pages\/Profile\/Profile\.tsx"\)/);
  assert.match(mainLayoutSource, /profile/);
  assert.match(sceneTableSource, /path:\s*"\/profile"[^}]*title:\s*"账号"/);
});

test("the native chat menu offers the permitted account page before any role is selected", () => {
  const compiled = ts.transpileModule(mainLayoutSource, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const exports = {};
  let permissions = [];
  const dependencies = {
    "react/jsx-runtime": jsxRuntime,
    react: { useEffect() {}, useState: initial => [initial, () => {}] },
    "react-router": { Link: "a", useLocation: () => ({ pathname: "/chat", key: "empty-chat" }) },
    "lucide-react": new Proxy({}, { get: (_, icon) => icon }),
    "~/components/transition/SceneCut": { useSceneCut: () => ({ cutTo() {} }) },
    "~/features/access/AccessProvider": { useAccess: () => ({
      canVisit: path => nativeGamePermission(accessPathPermission(path), permissions, true),
    }) },
    "~/lib/api/transport": { localGameReadsEnabled: () => true },
  };
  const requireDependency = name => dependencies[name] ?? new Proxy({}, { get: (_, component) => component });
  new Function("require", "exports", compiled)(requireDependency, exports);

  const links = node => {
    if (Array.isArray(node)) return node.flatMap(links);
    if (!node?.props) return [];
    return [...(node.type === "a" ? [node.props.to] : []), ...links(node.props.children)];
  };
  const menu = () => links(exports.CompanionNavigation({ totalUnread: 0 }));

  permissions = ["profile.view", "accounts.view", "settings.users.view"];
  assert.ok(menu().includes("/profile"));
  assert.ok(!menu().includes("/admin") && !menu().includes("/settings/users"));

  permissions = [];
  assert.ok(!menu().includes("/profile"));
});

test("profile page exposes editable personal data without runtime internals", () => {
  assert.ok(existsSync(profileUrl));
  const profileSource = readFileSync(profileUrl, "utf8");

  assert.match(profileSource, /authApi\.updateProfile/);
  assert.match(profileSource, /authApi\.sendContactCode/);
  assert.match(profileSource, /authApi\.verifyContact/);
  assert.match(profileSource, /authApi\.deleteContact/);
  assert.match(profileSource, /genderLabel/);
  assert.match(profileSource, /ProfileTimezoneField/);
  assert.match(profileSource, /logout/);
  assert.match(profileSource, /T2Button/);
  assert.match(profileSource, /profile-layout/);
  assert.doesNotMatch(profileSource, /to="\/tasks"/);
  assert.doesNotMatch(profileSource, /关于此客户端/);
  assert.doesNotMatch(profileSource, /客户端模式/);
  assert.doesNotMatch(profileSource, />后端地址</);
  assert.doesNotMatch(profileSource, />当前角色</);
  assert.doesNotMatch(profileSource, />权限</);
  assert.doesNotMatch(profileSource, /<button[\s>]/);
});

test("frontend api exposes auth context", () => {
  assert.match(apiSource, /type AuthContext/);
  assert.match(apiSource, /context\(\)/);
  assert.match(apiSource, /\/auth\/context/);
});

test("profile page exposes an avatar change entry point", () => {
  const profileSource = readFileSync(profileUrl, "utf8");

  assert.match(profileSource, /from "~\/components\/ui\/avatar"/);
  assert.match(profileSource, /T2AvatarCropper/);
  assert.match(profileSource, /aspect=\{1\}/);
  assert.match(profileSource, /authApi\.uploadAvatar/);
  assert.match(profileSource, /authApi\.deleteAvatar/);
  assert.match(profileSource, /updateUser\(/);
  assert.doesNotMatch(profileSource, /<button[\s>]/);
});

test("frontend api exposes account avatar upload and delete", () => {
  assert.match(apiSource, /uploadAvatar\(file: File\)/);
  assert.match(apiSource, /\/auth\/avatar/);
  assert.match(apiSource, /deleteAvatar\(\)/);
});
