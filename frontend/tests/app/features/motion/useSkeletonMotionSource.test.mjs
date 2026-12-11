import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const skeletonMotionSource = readFileSync(new URL("../../../../app/features/motion/useSkeletonMotion.ts", import.meta.url), "utf8");
const skeletonsSource = readFileSync(new URL("../../../../app/components/loading/T2PageSkeletons.tsx", import.meta.url), "utf8");

test("skeleton motion uses Web Animations API without GSAP and cleans up on reduced motion", () => {
  assert.doesNotMatch(skeletonMotionSource, /gsap/);
  assert.match(skeletonMotionSource, /\.animate\(/);
  assert.match(skeletonMotionSource, /prefers-reduced-motion/);
  assert.match(skeletonMotionSource, /cancelAll/);
  assert.match(skeletonMotionSource, /clearSkeletonMotion/);
});

test("skeleton motion exposes one shared DOM contract for every loading variant", () => {
  assert.match(skeletonMotionSource, /data-skeleton-motion/);
  assert.match(skeletonMotionSource, /data-skeleton-variant/);
  assert.match(skeletonMotionSource, /"lines" \| "graph" \| "breathe"/);
  assert.match(skeletonMotionSource, /backgroundPositionX/);
  assert.match(skeletonMotionSource, /opacity/);
  assert.match(skeletonMotionSource, /strokeDashoffset/);
  assert.doesNotMatch(skeletonMotionSource, /querySelectorAll\(["']\.[^"']+/);
});

test("page skeleton variants opt into the shared skeleton motion hook", () => {
  assert.match(skeletonsSource, /useSkeletonMotion/);
  assert.equal((skeletonsSource.match(/useSkeletonMotion\(/g) ?? []).length, 5);
  assert.match(skeletonsSource, /motion="line"/);
  assert.match(skeletonsSource, /data-skeleton-motion="block"/);
  assert.match(skeletonsSource, /data-skeleton-motion="node"/);
  assert.match(skeletonsSource, /data-skeleton-motion="link"/);
});
