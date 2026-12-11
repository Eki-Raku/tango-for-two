import assert from "node:assert/strict";
import test from "node:test";
import { initialAvatarCrop } from "../../../../app/components/ui/avatarCropGeometry.ts";

test("role crops use the largest top-left region in portrait, landscape and square originals", () => {
  for (const [width, height] of [[1664, 2496], [1200, 800], [640, 640]]) {
    for (const aspect of [1, 12 / 17]) {
      const crop = initialAvatarCrop(width, height, aspect, "top-left");
      assert.equal(crop.x, 0);
      assert.equal(crop.y, 0);
      assert.ok(crop.width <= 100 && crop.height <= 100);
      assert.ok(Math.abs(Math.max(crop.width, crop.height) - 100) < 1e-10);
      assert.ok(Math.abs((crop.width * width) / (crop.height * height) - aspect) < 1e-10);
    }
  }
});

test("personal avatar keeps the centered inset default", () => {
  const crop = initialAvatarCrop(640, 960, 1);
  assert.equal(crop.width, 90);
  assert.equal(crop.height, 60);
  assert.equal(crop.x, 5);
  assert.equal(crop.y, 20);
});


test("every supported side length keeps the default crop inside the source and touches a limiting edge", () => {
  for (let width = 1; width <= 8192; width++) {
    for (const height of [1, 17, width, Math.ceil(width * 17 / 12), 8192]) {
      if (height > 8192 || width * height > 32000000) continue;
      for (const aspect of [1, 12 / 17]) {
        const crop = initialAvatarCrop(width, height, aspect, "top-left");
        assert.ok(crop.width > 0 && crop.width <= 100 && crop.height > 0 && crop.height <= 100,
          JSON.stringify({ width, height, aspect, crop }));
        assert.equal(Math.max(crop.width, crop.height), 100);
        assert.ok(Math.abs(crop.width * width / (crop.height * height) - aspect) < 1e-12);
      }
    }
  }
});
