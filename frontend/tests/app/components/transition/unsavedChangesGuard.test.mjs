import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function createHookHarness() {
  const state = [];
  const effects = [];
  const contextValues = new Map();
  let cursor = 0;
  let pendingEffects = [];

  let stateDirty = false;
  const react = {
    createContext(defaultValue) {
      const ctx = { _defaultValue: defaultValue };
      ctx.Provider = ({ value, children }) => {
        const previous = contextValues.has(ctx) ? contextValues.get(ctx) : undefined;
        contextValues.set(ctx, value);
        const result = { type: "ContextProvider", props: { value, children }, _ctx: ctx, _prev: previous };
        return result;
      };
      return ctx;
    },
    useContext(ctx) {
      return contextValues.has(ctx) ? contextValues.get(ctx) : ctx._defaultValue;
    },
    useId() {
      const index = cursor++;
      return (state[index] ??= `hook-id-${index}`);
    },
    useRef(initial) {
      const index = cursor++;
      return (state[index] ??= { current: initial });
    },
    useCallback(fn, deps = []) {
      const index = cursor++;
      const prev = state[index];
      if (!prev || deps.some((item, i) => !Object.is(item, prev.deps[i]))) {
        state[index] = { deps, value: fn };
      }
      return state[index].value;
    },
    useMemo(factory, deps) {
      const index = cursor++;
      const prev = state[index];
      if (!prev || deps.some((item, i) => !Object.is(item, prev.deps[i]))) {
        state[index] = { deps, value: factory() };
      }
      return state[index].value;
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [
        state[index],
        next => {
          const resolved = typeof next === "function" ? next(state[index]) : next;
          if (!Object.is(resolved, state[index])) {
            state[index] = resolved;
            stateDirty = true;
          }
        },
      ];
    },
    useEffect(action, deps) {
      const index = cursor++;
      const old = effects[index];
      if (!old || deps.some((item, i) => !Object.is(item, old.deps[i]))) {
        pendingEffects.push(() => {
          old?.cleanup?.();
          effects[index] = { deps, cleanup: action() };
        });
      }
    },
  };

  const jsx = (type, props) => ({ type, props });

  function loadModule(relPath, customRequires = {}) {
    const mod = { exports: {} };
    const source = readFileSync(new URL(relPath, import.meta.url), "utf8");
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(code, {
      exports: mod.exports,
      module: mod,
      console,
      document: {},
      window: new EventTarget(),
      require(name) {
        if (name === "react") return react;
        if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
        if (name in customRequires) return customRequires[name];
        return new Proxy({}, { get: (_obj, key) => key });
      },
    });
    return mod.exports;
  }

  function renderTree(node) {
    if (!node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(renderTree);
    if (typeof node.type === "function") return renderTree(node.type(node.props));
    if (node.props && "children" in node.props) {
      const children = Array.isArray(node.props.children)
        ? node.props.children.map(renderTree)
        : renderTree(node.props.children);
      return { ...node, props: { ...node.props, children } };
    }
    return node;
  }

  return {
    loadModule,
    render(fn, props) {
      let tree;
      for (let pass = 0; pass < 5; pass += 1) {
        cursor = 0;
        pendingEffects = [];
        stateDirty = false;
        tree = renderTree(fn(props));
        const batch = pendingEffects;
        pendingEffects = [];
        batch.forEach(effect => effect());
        if (!stateDirty) break;
      }
      return tree;
    },
    cleanup() {
      effects.forEach(effect => effect?.cleanup?.());
    },
  };
}

function collectNodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(collectNodes);
  return [tree, ...collectNodes(tree.props?.children)];
}

test("ThemedDialog blocks accidental dismiss when dirty and invokes onDiscard only after confirmation", () => {
  const harness = createHookHarness();
  const unsavedCtx = harness.loadModule("../../../../app/components/transition/unsavedChangesContext.ts");
  const { ThemedDialog } = harness.loadModule("../../../../app/components/ui/themed-dialog.tsx", {
    "~/components/transition/unsavedChangesContext": unsavedCtx,
    "./dialog": { Dialog: "Dialog", DialogContent: "DialogContent", DialogTitle: "DialogTitle", DialogDescription: "DialogDescription" },
    "./t2-button": { T2Button: "T2Button" },
  });

  const events = [];
  const baseProps = {
    open: true,
    dirty: false,
    title: "编辑资料",
    confirmLabel: "保存",
    onConfirm: () => events.push("confirm"),
    onClose: () => events.push("close"),
    onCancel: () => events.push("cancel"),
    onDiscard: () => events.push("discard"),
  };

  let tree = harness.render(ThemedDialog, baseProps);
  collectNodes(tree).find(n => n.type === "Dialog").props.onOpenChange(false);
  assert.deepEqual(events, ["discard", "close"]);

  events.length = 0;
  const dirtyProps = { ...baseProps, dirty: true };
  tree = harness.render(ThemedDialog, dirtyProps);
  collectNodes(tree).find(n => n.type === "Dialog").props.onOpenChange(false);
  tree = harness.render(ThemedDialog, dirtyProps);
  assert.deepEqual(events, []);
  const confirmModal = collectNodes(tree).find(n => n.type === "Dialog" && n !== collectNodes(tree)[0] && n.props?.open);
  assert.ok(confirmModal, "dirty close should open unified discard confirm dialog");
  const keepEditing = collectNodes(confirmModal).find(n => n.type === "T2Button" && n.props?.children === "继续编辑");
  keepEditing.props.onClick();
  tree = harness.render(ThemedDialog, dirtyProps);
  assert.deepEqual(events, []);
  assert.equal(collectNodes(tree).filter(n => n.type === "Dialog").length, 1);

  collectNodes(tree).find(n => n.type === "T2Button" && n.props?.children === "取消").props.onClick();
  tree = harness.render(ThemedDialog, dirtyProps);
  const discardConfirm = collectNodes(tree).find(n => n.type === "T2Button" && n.props?.children === "放弃修改");
  assert.ok(discardConfirm);
  discardConfirm.props.onClick();
  assert.deepEqual(events, ["discard", "cancel"]);
  harness.cleanup();
});

test("Sheet uses the unified discard confirmation when dirty on close and resets after confirm", () => {
  const harness = createHookHarness();
  const unsavedCtx = harness.loadModule("../../../../app/components/transition/unsavedChangesContext.ts");
  const themedDialog = harness.loadModule("../../../../app/components/ui/themed-dialog.tsx", {
    "~/components/transition/unsavedChangesContext": unsavedCtx,
    "./dialog": { Dialog: "Dialog", DialogContent: "DialogContent", DialogTitle: "DialogTitle", DialogDescription: "DialogDescription" },
    "./t2-button": { T2Button: "T2Button" },
  });
  const { Sheet } = harness.loadModule("../../../../app/components/ui/sheet.tsx", {
    "~/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    "~/components/transition/unsavedChangesContext": unsavedCtx,
    "./dialog": { DialogOverlay: "DialogOverlay" },
    "./t2-button": { T2Button: "T2Button" },
    "./themed-dialog": themedDialog,
    "radix-ui": { Dialog: { Root: "SheetRoot", Trigger: "SheetTrigger", Close: "SheetClose", Portal: "SheetPortal", Content: "SheetContent", Title: "SheetTitle", Description: "SheetDescription" } },
  });

  const events = [];
  const props = {
    open: true,
    dirty: true,
    onOpenChange: next => events.push(`open:${next}`),
    onDiscard: () => events.push("discard"),
    children: { type: "div", props: { children: "body" } },
  };

  let tree = harness.render(Sheet, props);
  collectNodes(tree).find(n => n.type === "SheetRoot").props.onOpenChange(false);
  tree = harness.render(Sheet, props);
  assert.deepEqual(events, []);
  const discardBtn = collectNodes(tree).find(n => n.type === "T2Button" && n.props?.children === "放弃修改");
  assert.ok(discardBtn, "dirty Sheet close should render unified discard button");
  discardBtn.props.onClick();
  assert.deepEqual(events, ["discard", "open:false"]);

  events.length = 0;
  tree = harness.render(Sheet, { ...props, dirty: false });
  collectNodes(tree).find(n => n.type === "SheetRoot").props.onOpenChange(false);
  assert.deepEqual(events, ["open:false"]);
  harness.cleanup();
});

test("UnsavedChangesProvider centrally enforces beforeunload, route blocker, same-path blocker, saving lock, and guardAction", async () => {
  const harness = createHookHarness();
  const unsavedCtx = harness.loadModule("../../../../app/components/transition/unsavedChangesContext.ts");
  const themedDialog = harness.loadModule("../../../../app/components/ui/themed-dialog.tsx", {
    "~/components/transition/unsavedChangesContext": unsavedCtx,
    "./dialog": { Dialog: "Dialog", DialogContent: "DialogContent", DialogTitle: "DialogTitle", DialogDescription: "DialogDescription" },
    "./t2-button": { T2Button: "T2Button" },
  });

  let blockerCondition = null;
  let blockerState = "unblocked";
  let blockerLocation = { pathname: "/settings", key: "next" };
  let beforeUnloadHandler = null;
  const blockerActions = [];
  const sceneCutStates = [];
  let currentLocation = { pathname: "/settings", key: "curr" };

  const routerStub = {
    useLocation: () => currentLocation,
    useBeforeUnload: cb => { beforeUnloadHandler = cb; },
    useBlocker: cond => {
      blockerCondition = cond;
      return {
        state: blockerState,
        location: blockerLocation,
        proceed: () => blockerActions.push("proceed"),
        reset: () => blockerActions.push("reset"),
      };
    },
  };

  const providerMod = harness.loadModule("../../../../app/components/transition/UnsavedChangesProvider.tsx", {
    "react-router": routerStub,
    "~/components/transition/SceneCut": { useSceneCutBlocker: state => sceneCutStates.push(state) },
    "~/components/ui/themed-dialog": themedDialog,
    "./unsavedChangesContext": unsavedCtx,
  });

  const { UnsavedChangesProvider } = providerMod;
  const { useUnsavedChanges, useUnsavedChangesScope } = unsavedCtx;
  const discarded = [];
  let api;
  function Probe({ active, saving = false, blockOnSamePath = false }) {
    useUnsavedChangesScope({
      active,
      saving,
      blockOnSamePath,
      onDiscard: () => discarded.push(blockOnSamePath ? "same" : "path"),
    });
    api = useUnsavedChanges();
    return null;
  }

  function AppShell({ active, saving = false, blockOnSamePath = false }) {
    return {
      type: UnsavedChangesProvider,
      props: { children: { type: Probe, props: { active, saving, blockOnSamePath } } },
    };
  }

  harness.render(AppShell, { active: false });
  assert.equal(blockerCondition({ currentLocation: { pathname: "/settings", key: "1" }, nextLocation: { pathname: "/chat", key: "2" } }), false);

  harness.render(AppShell, { active: true });
  assert.equal(blockerCondition({ currentLocation: { pathname: "/settings", key: "1" }, nextLocation: { pathname: "/settings", key: "2" } }), false);
  assert.equal(blockerCondition({ currentLocation: { pathname: "/settings", key: "1" }, nextLocation: { pathname: "/chat", key: "2" } }), true);

  let prevented = false;
  const unloadEvent = { preventDefault() { prevented = true; }, returnValue: undefined };
  beforeUnloadHandler(unloadEvent);
  assert.equal(prevented, true);
  assert.equal(unloadEvent.returnValue, "");

  blockerState = "blocked";
  blockerLocation = { pathname: "/chat", key: "2" };
  let tree = harness.render(AppShell, { active: true });
  const blockerConfirm = collectNodes(tree).find(n => n.type === "T2Button" && n.props?.children === "放弃修改");
  assert.ok(blockerConfirm);
  blockerConfirm.props.onClick();
  assert.deepEqual(discarded, ["path"]);
  assert.deepEqual(blockerActions, ["proceed"]);

  blockerState = "unblocked";
  harness.render(AppShell, { active: true, blockOnSamePath: true });
  assert.equal(blockerCondition({ currentLocation: { pathname: "/settings", key: "1" }, nextLocation: { pathname: "/settings", key: "2" } }), true);

  blockerState = "blocked";
  blockerLocation = { pathname: "/settings", key: "2" };
  tree = harness.render(AppShell, { active: false, saving: true, blockOnSamePath: true });
  const savingDialog = collectNodes(tree).find(n => n.type === "Dialog" && n.props?.open);
  assert.ok(savingDialog);
  assert.ok(collectNodes(savingDialog).find(n => n.type === "T2Button" && n.props?.disabled === true));

  blockerState = "unblocked";
  let ran = 0;
  const promise = api.guardAction(true, () => { ran += 1; }, { confirmLabel: "确认切换" });
  tree = harness.render(AppShell, { active: true });
  const customConfirm = collectNodes(tree).find(n => n.type === "T2Button" && n.props?.children === "确认切换");
  assert.ok(customConfirm);
  customConfirm.props.onClick();
  assert.equal(await promise, true);
  assert.equal(ran, 1);

  assert.equal(sceneCutStates.at(-1), "unblocked");
  harness.cleanup();
});

test("all audited editable modules rely on the unified unsaved-changes guard without duplicate blockers", () => {
  const providerPath = new URL("../../../../app/components/transition/UnsavedChangesProvider.tsx", import.meta.url);
  const guardedFiles = [
    ["../../../../app/components/layout/MainLayout.tsx", /<UnsavedChangesProvider>/],
    ["../../../../app/components/ui/themed-dialog.tsx", /useUnsavedDialogGuard/],
    ["../../../../app/components/ui/sheet.tsx", /useUnsavedDialogGuard/],
    ["../../../../app/features/settings/SettingsDialog.tsx", /dirty = false/],
    ["../../../../app/features/settings/ModelSettingsSection.tsx", /useSettingsPending\(dirty\)/],
    ["../../../../app/pages/Settings/Settings.tsx", /useUnsavedChangesScope/],
    ["../../../../app/pages/Capabilities/Capabilities.tsx", /useUnsavedChangesScope[\s\S]*confirmDiscard/],
    ["../../../../app/pages/RoleEdit/RoleEdit.tsx", /useUnsavedChangesScope/],
    ["../../../../app/pages/RoleEdit/RoleEditView.tsx", /dirty=\{Boolean\(detailField/],
    ["../../../../app/features/memory/MemoryDetailSheet.tsx", /dirty=\{editingDirty\}[\s\S]*guardAction\(editingDirty/],
    ["../../../../app/pages/Profile/Profile.tsx", /dirty=\{timezone !== displayTimezone\}[\s\S]*dirty=\{profileName !== /],
    ["../../../../app/pages/Profile/ProfileContactDialog.tsx", /dirty=\{dirty\}/],
    ["../../../../app/components/role/RelationshipCognitionPanel.tsx", /dirty=\{Boolean\(dialog/],
    ["../../../../app/components/chat/UserStickerPanel.tsx", /useUnsavedChangesScope[\s\S]*guardAction\(editingDirty/],
  ];

  for (const [relPath, expectedPattern] of guardedFiles) {
    const content = readFileSync(new URL(relPath, import.meta.url), "utf8");
    assert.match(content, expectedPattern, `${relPath} must use the unified unsaved-changes guard`);
    if (new URL(relPath, import.meta.url).pathname !== providerPath.pathname) {
      assert.doesNotMatch(content, /\buseBlocker\b|\bbeforeunload\b|\buseBeforeUnload\b/, `${relPath} must not duplicate navigation/unload blockers`);
    }
  }
});
