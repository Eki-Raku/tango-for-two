import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { checkImageUpload } from "../../../../app/lib/image-upload.ts";

function mountProfile() {
  const source = readFileSync(new URL("../../../../app/pages/Profile/Profile.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const slots = [], calls = [];
  let index = 0;
  const user = { user_id: "test", user_name: "Test", email: "test@example.test", phone: null };
  let sessionId = "session-a";
  const updates = [];
  let finishAvatar;
  const store = { user, updateUser: value => updates.push(value), status: "authenticated" };
  const useAuthStore = Object.assign(select => select(store), { getState: () => store });
  const dependencies = {
    react: {
      useState: initial => { const i = index++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }]; },
      useRef: initial => slots[index++] ??= { current: initial },
      useEffect() {},
    },
    "react/jsx-runtime": { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) },
    "react-router": { useNavigate: () => () => {} },
    "~/components/transition/SceneCut": { useSceneNavigate: () => () => {} },
    "~/features/access/AccessProvider": { useAccess: () => ({ can: () => true }) },
    "~/features/onboarding/GuideProvider": { useGuide: () => null },
    "~/stores": { useAuthStore },
    "~/lib/account-scope": {
      selectCurrentAuthSessionId: () => sessionId,
      createAccountSessionKey: ({ accountId, sessionId }) => accountId && sessionId ? `${accountId}:${sessionId}` : "",
      currentAccountScopeKey: (_, accountId) => `${accountId}:${sessionId}`,
    },
    "~/hooks/useAppConfig": { useAppConfig: () => ({ backendPath: "", mode: "web" }) },
    "~/hooks/useT2Notice": { useT2Notice: () => ({ notice: {}, showNotice() {}, showError() {}, clearNotice() {} }) },
    "~/lib/private-assets": { useAuthenticatedAssetUrl: () => "" },
    "~/lib/image-upload": { checkImageUpload },
    "~/pages/Profile/profileDomain": { profileDisplayTimezone: () => "Asia/Shanghai", maskContact: () => "masked", genderLabel: () => "", GENDER_OPTIONS: [] },
    "./timezoneCatalog": { buildTimezoneOptions: () => [] },
    "~/lib/api": { authApi: {
      sendContactCode: async (target, channel) => { calls.push({ target, channel }); return { cooldown_seconds: 45 }; },
      uploadAvatar: () => new Promise(resolve => { finishAvatar = resolve; }),
    } },
  };
  const contactExports = {};
  const contactCode = ts.transpileModule(readFileSync(new URL("../../../../app/pages/Profile/ProfileContactDialog.tsx", import.meta.url), "utf8"), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const requireDependency = name => dependencies[name] ?? new Proxy({}, { get: (_, key) => key });
  new Function("require", "exports", contactCode)(requireDependency, contactExports);
  dependencies["./ProfileContactDialog"] = contactExports;
  const exports = {};
  new Function("require", "exports", compiled)(requireDependency, exports);
  const boundary = () => exports.default();
  const render = () => { index = 0; const scoped = boundary(); return scoped.type(scoped.props); };
  function find(tree, check) {
    if (!tree || typeof tree !== "object") return;
    if (tree.type === contactExports.ProfileContactDialog) return find(tree.type(tree.props), check);
    if (check(tree)) return tree;
    for (const child of [tree.props?.children].flat(Infinity)) {
      const result = find(child, check); if (result) return result;
    }
  }
  const contact = () => find(render(), node => node.type === "ThemedDialog" && node.props.title === "绑定手机号");
  find(render(), node => node.type === "ContactRow" && node.props.label === "手机号").props.onEdit();
  return { contact, find, calls, boundary, render, updates, finishAvatar: () => finishAvatar({ avatar_url: "/old-owner.png" }),
    switchOwner: (account, session) => { user.user_id = account; sessionId = session; } };
}

test("contact dialog uses server cooldown and keeps the submitted target locked", async () => {
  const fixture = mountProfile();
  fixture.find(fixture.contact(), node => node.type === "T2Input").props.onChange({ target: { value: "+8613800000000" } });
  await fixture.contact().props.onConfirm();
  const sent = fixture.contact();
  assert.equal(sent.props.confirmLabel, "确认更新");
  assert.equal(fixture.find(sent, node => node.type === "T2Input" && node.props.type === "tel").props.disabled, true);
  const resend = fixture.find(sent, node => node.type === "T2Button" && node.props.children === "45s 后重发");
  assert.equal(resend.props.disabled, true);
  await resend.props.onClick();
  assert.equal(fixture.calls.length, 1);
});

test("editing a contact after sending clears the code and cannot bypass cooldown", async () => {
  const fixture = mountProfile();
  fixture.find(fixture.contact(), node => node.type === "T2Input").props.onChange({ target: { value: "+8613800000000" } });
  await fixture.contact().props.onConfirm();
  fixture.find(fixture.contact(), node => node.type === "T2Input" && node.props.inputMode === "numeric").props.onChange({ target: { value: "123456" } });
  fixture.find(fixture.contact(), node => node.type === "T2Button" && Array.isArray(node.props.children) && node.props.children[0] === "修改").props.onClick();
  const editing = fixture.contact();
  assert.equal(editing.props.confirmDisabled, true);
  assert.equal(fixture.find(editing, node => node.type === "T2Input").props.disabled, false);
  assert.equal(fixture.find(editing, node => node.type === "T2Input" && node.props.inputMode === "numeric"), undefined);
  await editing.props.onConfirm();
  assert.equal(fixture.calls.length, 1);
});

test("profile drafts and loaded account data remount on account or session change", () => {
  const fixture = mountProfile();
  const original = fixture.boundary().key;
  assert.equal(fixture.boundary().key, original, "same session must preserve the draft");
  fixture.switchOwner("test", "session-b");
  assert.notEqual(fixture.boundary().key, original);
  const nextSession = fixture.boundary().key;
  fixture.switchOwner("other", "session-b");
  assert.notEqual(fixture.boundary().key, nextSession);
  fixture.switchOwner("", "");
  assert.equal(fixture.boundary(), null, "unauthenticated profile must not retain old account data");
});

test("late avatar completion cannot overwrite the replacement account profile", async () => {
  const fixture = mountProfile();
  const pngHeader = Buffer.from("89504e470d0a1a0a0000000d4948445200000140000001e0", "hex");
  const file = new File([pngHeader], "avatar.png", { type: "image/png" });
  await fixture.find(fixture.render(), node => node.type === "T2Input" && node.props.type === "file").props.onChange({ target: { files: [file], value: "" } });
  const cropper = fixture.find(fixture.render(), node => node.type === "T2AvatarCropper");
  assert.equal(cropper.props.open, true);
  const pending = cropper.props.onConfirm(file);
  fixture.switchOwner("replacement", "session-b");
  fixture.finishAvatar();
  await pending;
  assert.deepEqual(fixture.updates, []);
});
