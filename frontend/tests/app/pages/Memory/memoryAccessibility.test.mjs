import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSourceFamily } from "../../../helpers/readSourceFamily.mjs";
import ts from "typescript";
import { findFunctionSource, parseTypeScriptSource } from "../../../helpers/typescriptSourceContracts.mjs";

function loadPureFunction(path, name) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = findFunctionSource(parseTypeScriptSource(path, source), name);
  const exports = {};
  new Function("exports", ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(exports);
  return exports;
}
const graphModule = loadPureFunction("../../../../app/features/memory/memoryGraphCanvasShared.ts", "handleMemoryNodeKeyboardActivation");
const memoryPageModule = loadPureFunction("../../../../app/pages/Memory/Memory.tsx", "getMemoryPageTransition");
const graphSource = readSourceFamily(
  new URL("../../../../app/features/memory/MemoryGraphCanvas.tsx", import.meta.url),
  "utf8",
);
const memoryPageSource = readSourceFamily(
  new URL("../../../../app/pages/Memory/Memory.tsx", import.meta.url),
  "utf8",
);

function keyboardEvent(key) {
  const calls = { prevented: 0, stopped: 0 };
  return {
    event: {
      key,
      preventDefault() { calls.prevented += 1; },
      stopPropagation() { calls.stopped += 1; },
    },
    calls,
  };
}

test("memory node keyboard activation handles Enter and Space without imitating pointer drag", () => {
  assert.equal(typeof graphModule.handleMemoryNodeKeyboardActivation, "function");
  let activations = 0;

  const enter = keyboardEvent("Enter");
  assert.equal(graphModule.handleMemoryNodeKeyboardActivation(
    enter.event,
    false,
    () => { activations += 1; },
  ), true);
  assert.deepEqual(enter.calls, { prevented: 1, stopped: 1 });

  const space = keyboardEvent(" ");
  assert.equal(graphModule.handleMemoryNodeKeyboardActivation(
    space.event,
    false,
    () => { activations += 1; },
  ), true);
  assert.deepEqual(space.calls, { prevented: 1, stopped: 1 });
  assert.equal(activations, 2);

  const unrelated = keyboardEvent("ArrowRight");
  assert.equal(graphModule.handleMemoryNodeKeyboardActivation(
    unrelated.event,
    false,
    () => { activations += 1; },
  ), false);
  assert.deepEqual(unrelated.calls, { prevented: 0, stopped: 0 });
  assert.equal(activations, 2);
});

test("memory node keyboard activation is suppressed while a drag gesture owns the node", () => {
  assert.equal(typeof graphModule.handleMemoryNodeKeyboardActivation, "function");
  let activations = 0;
  const enter = keyboardEvent("Enter");

  assert.equal(graphModule.handleMemoryNodeKeyboardActivation(
    enter.event,
    true,
    () => { activations += 1; },
  ), false);
  assert.equal(activations, 0);
  assert.deepEqual(enter.calls, { prevented: 1, stopped: 1 });
});

test("interactive SVG memory nodes expose button selection semantics and a visible focus ring", () => {
  assert.match(graphSource, /role="group"/);
  assert.match(graphSource, /tabIndex=\{0\}/);
  assert.match(graphSource, /role="button"/);
  assert.match(graphSource, /aria-pressed=\{selected\}/);
  assert.match(graphSource, /aria-label=\{`预览\$\{memoryKindLabel\(node\.kind\)\}：\$\{node\.label\}`\}/);
  assert.match(graphSource, /aria-expanded=\{selected\}/);
  assert.match(graphSource, /onKeyDown=/);
  assert.match(graphSource, /data-memory-node-focus/);
  assert.match(graphSource, /group-focus-visible:opacity-100/);
});

test("memory page transition state removes fades when reduced motion is requested", () => {
  assert.equal(typeof memoryPageModule.getMemoryPageTransition, "function");
  assert.deepEqual(memoryPageModule.getMemoryPageTransition(true, 0.15, true), {
    initial: false,
    animate: { opacity: 1 },
    exit: { opacity: 1 },
    transition: { duration: 0 },
  });
  assert.deepEqual(memoryPageModule.getMemoryPageTransition(false, 0.15, true), {
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0 },
    transition: { duration: 0.15 },
  });
});

test("MemoryPage reads the OS reduced-motion preference for presence coordination", () => {
  assert.match(memoryPageSource, /useReducedMotion\(\)/);
  assert.match(memoryPageSource, /mode=\{prefersReducedMotion \? "sync" : "wait"\}/);
  assert.match(memoryPageSource, /initial=\{!prefersReducedMotion\}/);
});
