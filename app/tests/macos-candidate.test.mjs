import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const verifier = fileURLToPath(new URL("../scripts/verify-macos-candidate.sh", import.meta.url));
const expected = "org.example.candidate";

test("核对实际 Mac 包的应用标识、签名和试用渠道", {skip: process.platform !== "darwin"}, t => {
  const root = mkdtempSync(join(tmpdir(), "t2-signing-check-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const source = join(root, "sample.c");
  writeFileSync(source, "int main(void) { return 0; }\n");
  for (const identifier of [expected, "org.example.other"]) {
    const app = join(root, identifier + ".app");
    const contents = join(app, "Contents");
    const binary = join(contents, "MacOS", "Sample");
    mkdirSync(join(contents, "MacOS"), {recursive: true});
    const plist = join(contents, "Info.plist");
    execFileSync("plutil", ["-create", "xml1", plist]);
    for (const [key, value] of Object.entries({
      CFBundleIdentifier: identifier, CFBundleExecutable: "Sample",
      CFBundlePackageType: "APPL", CFBundleVersion: "1", CFBundleName: "Sample",
    })) execFileSync("plutil", ["-insert", key, "-string", value, plist]);
    execFileSync("cc", [source, "-o", binary]);
    execFileSync("codesign", ["--remove-signature", binary]);
    for (const signed of [false, true]) {
      if (signed) execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", app]);
      for (const local of [false, true]) {
        for (const locale of ["C", "en_US.UTF-8", "zh_CN.UTF-8"]) {
          const output = mkdtempSync(join(root, "receipt-"));
          const check = spawnSync("/bin/bash", [verifier, app, expected, output], {
            env: {...process.env, LC_ALL: locale, T2_MACOS_ADHOC: local ? "1" : "0"}, encoding: "utf8",
          });
          const accepted = identifier === expected && signed && local;
          assert.equal(check.status === 0, accepted, JSON.stringify({identifier, signed, local, locale, error: check.stderr}));
          if (identifier !== expected) {
            assert.equal(check.status, 1);
            assert.equal(check.stderr, `Mac 候选包标识不符：预期 ${expected}，实际 ${identifier}\n`);
          }
          if (accepted) {
            assert.equal(check.stderr, "");
            assert.match(readFileSync(join(output, "macos-signature.txt"), "utf8"), /^Identifier=org\.example\.candidate$/m);
          }
        }
      }
    }
  }
});
