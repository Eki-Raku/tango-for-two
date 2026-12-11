import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// Execute the actual component with deterministic hooks and a pending canvas encoder.
// Browser coverage independently exercises native PNG pixels and the normal role page.
function mountCropper(geometry = () => ({ unit: "%", x: 0, y: 0, width: 50, height: 50 })) {
  const source = readFileSync(new URL("../../../../app/components/ui/t2-avatar-cropper.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const slots = [], effects = [], pendingEffects = [], encodings = [], confirmed = [], draws = [];
  let index = 0, effectIndex = 0, cancellations = 0;
  const props = { open: true, imageSrc: "blob:original", onCancel: () => { cancellations++; }, onConfirm: file => confirmed.push(file) };
  const dependencies = {
    react: {
      useRef: value => slots[index++] ??= { current: value },
      useState: initial => { const i = index++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = value; }]; },
      useCallback: callback => callback,
      useLayoutEffect: (work, deps) => {
        const i = effectIndex++, old = effects[i];
        if (old && deps.every((value, n) => Object.is(value, old.deps[n]))) return;
        pendingEffects.push(() => { old?.cleanup?.(); effects[i] = { deps, cleanup: work() }; });
      },
    },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "react-image-crop": { default: "crop", convertToPixelCrop: (crop, width, height) => ({ x: crop.x * width / 100, y: crop.y * height / 100, width: crop.width * width / 100, height: crop.height * height / 100 }) },
    "react-image-crop/dist/ReactCrop.css": {},
    "./avatarCropGeometry": { initialAvatarCrop: geometry },
    "~/components/ui/dialog": Object.fromEntries(["Dialog", "DialogContent", "DialogFooter", "DialogHeader", "DialogTitle", "DialogDescription"].map(key => [key, key])),
    "~/components/ui/t2-button": { T2Button: "button" },
  };
  const exports = {};
  const document = { createElement: tag => {
    assert.equal(tag, "canvas");
    return { getContext: () => ({ drawImage: (...args) => draws.push(args.slice(1)) }), toBlob: (callback, mimeType) => {
      encodings.push(() => callback(new Blob(["offline-encoded-pixels"], { type: mimeType })));
    } };
  } };
  new Function("require", "exports", "document", compiled)(name => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`); return dependencies[name];
  }, exports, document);
  function render(next = {}) {
    Object.assign(props, next); index = 0; effectIndex = 0;
    const tree = exports.T2AvatarCropper(props); pendingEffects.splice(0).forEach(run => run()); return tree;
  }
  function find(tree, check) {
    if (!tree || typeof tree !== "object") return;
    if (check(tree)) return tree;
    for (const child of [tree.props?.children].flat(Infinity)) { const result = find(child, check); if (result) return result; }
  }
  function ready(next = {}, dimensions = {}) {
    const tree = render(next), image = find(tree, node => node.type === "img");
    image.props.ref.current = { width: 240, height: 340, naturalWidth: 480, naturalHeight: 680, ...dimensions };
    image.props.onLoad({ currentTarget: image.props.ref.current }); return render();
  }
  const confirm = tree => find(tree, node => node.type === "button" && node.props.children !== "取消").props.onClick();
  const cancel = tree => find(tree, node => node.type === "button" && node.props.children === "取消").props.onClick();
  const resolve = () => encodings.shift()();
  return { render, ready, confirm, cancel, resolve, confirmed, encodings, cancellations: () => cancellations,
    find, draws,
    unmount: () => effects.forEach(effect => effect?.cleanup?.()) };
}

for (const change of ["cancel-button", "dialog-close", "closed", "source", "unmount"]) {
  test(`pending canvas export is ignored after ${change}`, async () => {
    const fixture = mountCropper(), tree = fixture.ready();
    const pending = fixture.confirm(tree); assert.equal(fixture.encodings.length, 1);
    if (change === "cancel-button") fixture.cancel(tree);
    if (change === "dialog-close") tree.props.onOpenChange(false);
    if (change === "closed") fixture.render({ open: false });
    if (change === "source") fixture.ready({ imageSrc: "blob:replacement" });
    if (change === "unmount") fixture.unmount();
    fixture.resolve(); await pending; assert.deepEqual(fixture.confirmed, []);
    if (change.includes("cancel") || change === "dialog-close") assert.equal(fixture.cancellations(), 1);
  });
}

test("a current export still confirms once with the encoded file", async () => {
  const fixture = mountCropper(), pending = fixture.confirm(fixture.ready({ fileName: "original.png" }));
  fixture.resolve(); await pending;
  assert.equal(fixture.confirmed.length, 1); assert.equal(fixture.confirmed[0].name, "original.png");
  assert.equal(fixture.confirmed[0].type, "image/png"); assert.equal(await fixture.confirmed[0].text(), "offline-encoded-pixels");
});

test("reopening after cancellation accepts only the new export", async () => {
  const fixture = mountCropper(), oldTree = fixture.ready(), oldPending = fixture.confirm(oldTree);
  fixture.cancel(oldTree); fixture.render({ open: false });
  const currentPending = fixture.confirm(fixture.ready({ open: true, imageSrc: "blob:new-original" }));
  fixture.resolve(); await oldPending; assert.deepEqual(fixture.confirmed, []);
  fixture.resolve(); await currentPending; assert.equal(fixture.confirmed.length, 1);
});

test("changing images clears the previous crop until the replacement loads", () => {
  const fixture = mountCropper();
  fixture.ready();
  fixture.render({ imageSrc: "blob:replacement" });
  const tree = fixture.render();
  const button = fixture.find(tree, node => node.type === "button" && node.props.children !== "取消");
  assert.equal(button.props.disabled, true);
});

test("a broken replacement image disables confirmation and offers recovery", () => {
  const fixture = mountCropper(), tree = fixture.ready();
  fixture.find(tree, node => node.type === "img").props.onError();
  const failed = fixture.render();
  assert.equal(fixture.find(failed, node => node.type === "button" && node.props.children !== "取消").props.disabled, true);
  assert.match(fixture.find(failed, node => node.props.role === "alert").props.children, /重新选择图片/);
});

test("resizing the preview preserves the same original-image crop coordinates", async () => {
  const fixture = mountCropper(), tree = fixture.ready();
  Object.assign(fixture.find(tree, node => node.type === "img").props.ref.current, { width: 120, height: 170 });
  const pending = fixture.confirm(tree);
  assert.deepEqual(fixture.draws[0].slice(0, 4), [0, 0, 240, 340]);
  fixture.resolve(); await pending;
  assert.equal(fixture.confirmed.length, 1);
});


test("a decoded image offers the same initial source pixels at every preview size", async () => {
  const { initialAvatarCrop } = await import("../../../../app/components/ui/avatarCropGeometry.ts");
  for (const [nativeWidth, nativeHeight] of [[1, 8192], [8192, 1], [641, 959], [1920, 1080]]) {
    for (const aspect of [1, 12 / 17]) {
      const expectedWidth = Math.min(nativeWidth, nativeHeight * aspect);
      for (const scale of [1 / 200, 0.1375, 0.5, 1]) {
        const fixture = mountCropper(initialAvatarCrop);
        const tree = fixture.ready({ aspect, initialPlacement: "top-left" }, {
          width: Math.round(nativeWidth * scale), height: Math.round(nativeHeight * scale),
          naturalWidth: nativeWidth, naturalHeight: nativeHeight,
        });
        const pending = fixture.confirm(tree);
        assert.equal(fixture.encodings.length, 1, JSON.stringify({ nativeWidth, nativeHeight, scale }));
        const [x, y, width, height] = fixture.draws[0];
        assert.deepEqual([x, y], [0, 0]);
        assert.ok(Math.abs(width - expectedWidth) < 1e-8);
        assert.ok(Math.abs(height - expectedWidth / aspect) < 1e-8);
        fixture.resolve();
        await pending;
      }
    }
  }
});
