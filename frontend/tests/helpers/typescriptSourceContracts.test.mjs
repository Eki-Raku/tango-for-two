import assert from "node:assert/strict";
import test from "node:test";

import {
  findFunctionSource,
  parseTypeScriptSource,
} from "./typescriptSourceContracts.mjs";


test("source contract helper extracts declarations and assigned functions by exact name", () => {
  const source = `
    async function declared(value: string) { await save(value); }
    const arrow = (value: number) => value + 1;
    const expression = function (value: number) { return value - 1; };
  `;
  const sourceFile = parseTypeScriptSource("fixture.ts", source);

  assert.match(findFunctionSource(sourceFile, "declared"), /await save\(value\)/);
  assert.match(findFunctionSource(sourceFile, "arrow"), /value \+ 1/);
  assert.match(findFunctionSource(sourceFile, "expression"), /value - 1/);
});


test("source contract helper parses TSX and fails closed for missing or duplicate names", () => {
  const tsx = parseTypeScriptSource("fixture.tsx", `
    function Panel() { return <section data-slot="provider" />; }
  `);
  assert.match(findFunctionSource(tsx, "Panel"), /data-slot="provider"/);

  assert.throws(() => findFunctionSource(tsx, "missing"), /missing function: missing/);

  const duplicate = parseTypeScriptSource("duplicate.ts", `
    function repeated() { return 1; }
    const repeated = () => 2;
  `);
  assert.throws(() => findFunctionSource(duplicate, "repeated"), /duplicate function: repeated/);
});


test("source contract helper rejects syntax errors instead of querying a recovered tree", () => {
  assert.throws(
    () => parseTypeScriptSource("broken.ts", "function broken( {"),
    /cannot parse broken\.ts/,
  );
});
