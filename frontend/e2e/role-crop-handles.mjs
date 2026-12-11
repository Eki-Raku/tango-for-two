import assert from "node:assert/strict";

const cropSelector = ".ReactCrop__crop-selection";
/** @type {[string, number, number][]} */
const corners = [["nw", 1, 1], ["ne", -1, 1], ["sw", 1, -1], ["se", -1, -1]];

/** @param {import("playwright").Locator} crop */
async function cropPosition(crop) {
  return crop.evaluate(node => {
    const image = node.closest(".ReactCrop")?.querySelector("img")?.getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    if (!image) throw new Error("裁剪原图尚未加载");
    return { left: bounds.left - image.left, top: bounds.top - image.top,
      right: image.right - bounds.right, bottom: image.bottom - bounds.bottom,
      x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
      imageRight: image.right, imageBottom: image.bottom };
  });
}

/**
 * @param {import("playwright").Locator} crop
 * @param {boolean} touch
 * @param {[string, number, number]} corner
 */
async function cornerTarget(crop, touch, [direction, dx, dy]) {
  const handle = crop.locator(".ReactCrop__drag-handle.ord-" + direction);
  await handle.waitFor();
  const geometry = await handle.evaluate((node, [dx, dy]) => {
    const box = node.getBoundingClientRect();
    const stage = node.closest(".avatar-crop-stage")?.getBoundingClientRect();
    const x = dx > 0 ? box.left + 2 : box.right - 2;
    const y = dy > 0 ? box.top + 2 : box.bottom - 2;
    return { x, y,
      entire: stage && box.left >= stage.left && box.right <= stage.right
        && box.top >= stage.top && box.bottom <= stage.bottom,
      onScreen: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
      hit: document.elementFromPoint(x, y) === node,
      handleWidth: box.width,
      handleHeight: box.height,
      coarse: matchMedia("(any-pointer: coarse)").matches };
  }, [dx, dy]);
  const minimum = touch ? 43 : 27;
  assert.ok(geometry.entire && geometry.hit && geometry.onScreen
    && geometry.coarse === touch && geometry.handleWidth >= minimum && geometry.handleHeight >= minimum,
  JSON.stringify({ direction, geometry }));
  return geometry;
}

/**
 * @param {import("playwright").Page} page
 * @param {import("playwright").CDPSession | null} touch
 * @param {{x: number, y: number}} from
 * @param {{x: number, y: number}} to
 */
async function drag(page, touch, from, to) {
  if (touch) {
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
  }
}

/**
 * Assert all four hit areas at the initial image edge and actually change the crop with each corner.
 * With oppositeEdge, also move the selection flush against the far edges and repeat the hit checks.
 * @param {import("playwright").Page} page
 * @param {boolean} mobile
 * @param {boolean} [oppositeEdge]
 */
export async function resizeFourCorners(page, mobile, oppositeEdge = false) {
  const crop = page.locator(cropSelector);
  await crop.waitFor();
  await page.waitForFunction(() => document.querySelector(".avatar-crop-dialog")?.getAnimations().every(animation => animation.playState === "finished"));
  const initial = await cropPosition(crop);
  assert.ok(Math.abs(initial.left) < 1 && Math.abs(initial.top) < 1, JSON.stringify(initial));
  for (const corner of corners) await cornerTarget(crop, mobile, corner);
  const touch = mobile ? await page.context().newCDPSession(page) : null;
  try {
    for (const corner of corners) {
      const [direction, dx, dy] = corner;
      const { x, y } = await cornerTarget(crop, mobile, corner);
      const before = await crop.boundingBox();
      assert.ok(before);
      const distance = (page.viewportSize()?.height ?? 1000) < 480 ? 9 : 16;
      await drag(page, touch, { x, y }, { x: x + distance * dx, y: y + (distance + 2) * dy });
      await page.waitForFunction(({ selector, width }) => {
        const selected = document.querySelector(selector);
        return selected && width - selected.getBoundingClientRect().width >= 5;
      }, { selector: cropSelector, width: before.width });
      const after = await crop.boundingBox();
      assert.ok(after && before.width - after.width >= 5, JSON.stringify({ before, after, direction }));
    }
    if (oppositeEdge) {
      const { x, y, imageRight, imageBottom } = await cropPosition(crop);
      await drag(page, touch, { x, y }, { x: imageRight - 2, y: imageBottom - 2 });
      await page.waitForFunction(selector => {
        const selection = document.querySelector(selector);
        const image = selection?.closest(".ReactCrop")?.querySelector("img")?.getBoundingClientRect();
        const bounds = selection?.getBoundingClientRect();
        return image && bounds && Math.abs(image.right - bounds.right) < 1
          && Math.abs(image.bottom - bounds.bottom) < 1;
      }, cropSelector);
      for (const corner of corners) await cornerTarget(crop, mobile, corner);
    }
  } finally {
    await touch?.detach();
  }
}
