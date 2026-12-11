import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveFrontendBackendUrl } from "../../scripts/frontend-backend-config.mjs";

test("backend address has one local source with an explicit build override", (context) => {
  const frontendRoot = mkdtempSync(join(tmpdir(), "t2-backend-config-"));
  context.after(() => rmSync(frontendRoot, { recursive: true, force: true }));
  writeFileSync(join(frontendRoot, ".env"), "VITE_T2_BACKEND_URL=https://legacy.example.test\n", "utf8");
  writeFileSync(join(frontendRoot, ".env.local"), "VITE_T2_BACKEND_URL=https://local.example.test\n", "utf8");

  assert.equal(
    resolveFrontendBackendUrl({ env: {}, frontendRoot }),
    "https://local.example.test",
  );
  assert.equal(
    resolveFrontendBackendUrl({
      env: { VITE_T2_BACKEND_URL: "https://ci.example.test" },
      frontendRoot,
    }),
    "https://ci.example.test",
  );
});

test("backend address rejects temporary Quick Tunnel endpoints", (context) => {
  const frontendRoot = mkdtempSync(join(tmpdir(), "t2-backend-config-"));
  context.after(() => rmSync(frontendRoot, { recursive: true, force: true }));
  writeFileSync(
    join(frontendRoot, ".env.local"),
    "VITE_T2_BACKEND_URL=https://temporary-preview.trycloudflare.com\n",
    "utf8",
  );

  assert.throws(
    () => resolveFrontendBackendUrl({ env: {}, frontendRoot }),
    /temporary tunnel/i,
  );
});
