import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import ts from "typescript";

test("legacy workshop drafts map both ways to explicit modes and honor busy state", () => {
  const source = readFileSync(new URL("../../../../app/features/role-workshop/components/ImmersionToggle.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)(name => name === "react/jsx-runtime"
    ? { jsx: (type, props) => ({ type, props }) }
    : { InteractionModePicker: "InteractionModePicker" }, exports);
  for (const on of [true, false]) {
    const changes = [];
    const tree = exports.default({ on, disabled: true, onChange: value => changes.push(value) });
    assert.equal(tree.props.value, on ? "remote" : "scene");
    assert.equal(tree.props.disabled, true);
    tree.props.onChange("scene");
    tree.props.onChange("remote");
    assert.deepEqual(changes, [false, true]);
  }
});
