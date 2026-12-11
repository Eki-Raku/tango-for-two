import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const scanner = fileURLToPath(new URL("../scripts/verify-release-privacy.py", import.meta.url));
const archiveFixture = `
from sys import argv
from zipfile import ZipFile
with ZipFile(argv[1], "w") as apk:
    apk.writestr("resources.arsc", b"\\x01" + argv[2].encode(argv[3]) + b"\\x00")
`;

test("发布隐私门禁在三种字符串编码下拒绝私有标识和本机路径", () => {
  const folder = mkdtempSync(join(tmpdir(), "t2-release-privacy-"));
  const apk = join(folder, "fixture.apk");
  const markers = join(folder, "markers");
  const entries = [
    ["private-fixture-account", false],
    ["QA-AUDIT@fixture.invalid", false],
    ["/Users/fixture-without-marker/build/lib.rs", false],
    ["/home/fixture-user/.cargo/registry/lib.rs", false],
    [String.raw`C:\Users\fixture-without-marker\build\lib.rs`, false],
    ["com.tangofortwo", true],
    ["/t2-build/cargo/registry/lib.rs", true],
  ];
  writeFileSync(markers, "private-fixture-account\nqa-audit@fixture.invalid\n", { mode: 0o600 });
  const env = { ...process.env, T2_RELEASE_PRIVACY_MARKERS_FILE: markers };

  try {
    for (const encoding of ["utf-8", "utf-16-le", "utf-16-be"]) {
      for (const [value, accepted] of entries) {
        const prepared = spawnSync("python3", ["-c", archiveFixture, apk, value, encoding]);
        assert.equal(prepared.status, 0, prepared.stderr?.toString());
        const result = spawnSync("python3", [scanner, apk], { env, encoding: "utf8" });
        assert.equal(result.status, accepted ? 0 : 1, `${encoding} ${value}: ${result.stderr}`);
        if (!accepted) assert.match(result.stderr, /Android 发布包仍含/);
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
