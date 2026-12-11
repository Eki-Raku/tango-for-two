import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const routesSource = readFileSync(new URL("../../../../app/routes.ts", import.meta.url), "utf8");
const landingUrl = new URL("../../../../app/pages/LandingHome/LandingHome.tsx", import.meta.url);

test("home owns the public landing while Chat keeps one protected route owner", () => {
  assert.equal(existsSync(fileURLToPath(landingUrl)), true, "public landing route is missing");
  const landingSource = readFileSync(landingUrl, "utf8");

  assert.match(routesSource, /index\("pages\/LandingHome\/LandingHome\.tsx",\s*\{\s*id:\s*"landing-home"\s*\}\)/);
  assert.match(routesSource, /route\("chat",\s*"pages\/Chat\/Chat\.tsx"\)/);
  assert.doesNotMatch(routesSource, /index\("pages\/Chat\/Chat\.tsx"/);
  assert.doesNotMatch(landingSource, /~\/pages\/Chat/);
});
