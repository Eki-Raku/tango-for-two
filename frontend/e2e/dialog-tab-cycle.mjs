import assert from "node:assert/strict";

/**
 * @param {import("playwright").Page} page
 * @param {import("playwright").Locator} dialog
 * @param {import("playwright").Locator} first
 * @param {import("playwright").Locator} last
 */
export async function assertDialogTabEdges(page, dialog, first, last) {
  for (const { key, from, to } of [
    { key: "Tab", from: last, to: first },
    { key: "Shift+Tab", from: first, to: last },
  ]) {
    await from.focus();
    await page.keyboard.press(key);
    const actual = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 240));
    assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true, `${key} escaped: ${actual}`);
    assert.equal(await to.evaluate(el => el === document.activeElement), true, `${key} did not wrap: ${actual}`);
  }
}
