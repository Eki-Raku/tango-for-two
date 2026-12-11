import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import * as roleName from "../../../../app/lib/role-name.ts";
import { canSkipWorkshopSearch, resolveWorkshopError } from "../../../../app/features/role-workshop/errorMessages.ts";

const source = readFileSync(new URL("../../../../app/features/role-workshop/stages/Step1Collect.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const primitive = name => Object.assign(() => null, { displayName: name });
const dependencies = {
  "react/jsx-runtime": jsx,
  "~/lib/role-name": roleName,
  "~/components/ui/t2-label": { T2Label: primitive("label") },
  "~/components/ui/t2-button": { T2Button: primitive("button") },
  "~/components/ui/t2-input": { T2Input: primitive("input") },
  "../components/ImmersionToggle": { default: primitive("toggle") },
  "../components/WorkshopIcon": { default: primitive("icon") },
  "../constants": { STEP1_HEADING: "你想和谁对话？" },
};
const exports = {};
new Function("require", "exports", compiled)(name => {
  assert.ok(name in dependencies, `unexpected dependency ${name}`);
  return dependencies[name];
}, exports);
const Step1Collect = exports.default;
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement(node)) return [];
  return [node, ...nodes(node.props.children)];
}

function render(code, busy = false) {
  const submissions = [], changes = [];
  const error = resolveWorkshopError({ status: "error", error_code: code, error_message: "旧服务端只建议换名称" });
  const tree = Step1Collect({ initialName: " 亚瑟·摩根 ", initialSourceWork: " 荒野大镖客：救赎2 ", initialImmersion: true,
    busy, searchBlocked: canSkipWorkshopSearch(error), onSubmit: input => submissions.push(input), onDraftChange: input => changes.push(input) });
  return { nodes: nodes(tree), submissions, changes, error };
}

test("missing search configuration, no sources and search challenges offer explicit skip without resubmitting or discarding inputs", () => {
  for (const code of ["WS-2003", "WS-3001", "WS-3006", "WS-3007"]) {
    const f = render(code);
    assert.deepEqual(f.submissions, []);
    assert.deepEqual(f.changes, []);
    assert.deepEqual(f.nodes.filter(node => node.type.displayName === "input").map(node => node.props.value),
      [" 亚瑟·摩根 ", " 荒野大镖客：救赎2 "]);
    const button = f.nodes.find(node => node.props.children === "跳过检索继续");
    assert.equal(button.props.disabled, false);
    button.props.onClick();
    assert.deepEqual(f.submissions, [{ name: "亚瑟·摩根", sourceWork: "荒野大镖客：救赎2", immersion: true, skipSearch: true }]);
  }
});

test("incomplete native search offers accurate guidance while single fields retain direct editing", () => {
  for (const input of [{ error_code: "WS-3007", error_message: "旧解析错误提示" },
    { name: "ApiError", errorCode: "WS-3007", userMessage: "旧解析错误提示" }]) {
    const resolved = resolveWorkshopError(input);
    assert.match(resolved.message, /联网检索未完成/);
    assert.match(resolved.message, /重试，或跳过/);
    const single = resolveWorkshopError(input, true);
    assert.match(single.message, /联网检索失败/);
    assert.doesNotMatch(single.message, /跳过/);
  }
  assert.equal(render("WS-3007", true).nodes.find(node => node.props.children === "跳过检索继续").props.disabled, true);
});

test("budget, authentication and transient generation errors do not expose a search bypass", () => {
  for (const code of ["LLM-2006", "WS-2004", "WS-3002", "WS-3003"]) {
    assert.ok(!render(code).nodes.some(node => node.props.children === "跳过检索继续"));
  }
  assert.equal(canSkipWorkshopSearch(null), false);
  assert.equal(render("WS-3001", true).nodes.find(node => node.props.children === "跳过检索继续").props.disabled, true);
});

test("pending generation locks its name and source inputs", () => {
  for (const busy of [false, true]) {
    const fields = render("WS-3001", busy).nodes.filter(node => node.type.displayName === "input");
    assert.equal(fields.length, 2);
    assert.ok(fields.every(node => node.props.disabled === busy));
  }
});

test("old and API error envelopes receive current guidance; single fields point to editable content", () => {
  for (const input of [{ error_code: "WS-3001", error_message: "旧服务端只建议换名称" },
    { name: "ApiError", errorCode: "WS-3001", userMessage: "旧服务端只建议换名称" }]) {
    assert.match(resolveWorkshopError(input).message, /核对角色名与作品/);
    const single = resolveWorkshopError(input, true);
    assert.match(single.message, /未找到角色资料/);
    assert.doesNotMatch(single.message, /跳过检索/);
  }
});
