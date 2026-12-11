import assert from "node:assert/strict";
import test from "node:test";

import { chromium } from "playwright";

process.env.T2_CORE_BACKEND_URL = "https://api.fixture.example.test";

const fixture = await import(
  "../../../e2e/core-journey-fixture.mjs?role-card-locator-contract"
);

function legacyRoleCardControls(page, roleName) {
  const roleHeading = page.getByRole("heading", {
    name: roleName,
    exact: true,
  });
  const roleCard = page.locator("article").filter({ has: roleHeading });
  return {
    frontTrigger: roleCard.locator("[data-role-card-front-trigger]"),
    actions: roleCard.getByRole("group", {
      name: `${roleName}的角色操作`,
      exact: true,
    }),
  };
}

test("Core Journey locates the role-card control without relying on an aria-hidden heading", async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <article>
        <div aria-hidden="true">
          <h3>星弦</h3>
        </div>
        <button
          type="button"
          data-role-card-front-trigger
          aria-label="查看星弦的角色操作"
          aria-controls="role-card-actions-7"
          aria-expanded="false"
        ></button>
        <div
          id="role-card-actions-7"
          role="group"
          aria-label="星弦的角色操作"
          aria-hidden="true"
          inert
        >
          <button type="button">设为当前</button>
        </div>
      </article>
      <script>
        document.querySelector('[data-role-card-front-trigger]').addEventListener('click', (event) => {
          const actions = document.querySelector('#role-card-actions-7');
          event.currentTarget.setAttribute('aria-hidden', 'true');
          actions.setAttribute('aria-hidden', 'false');
          actions.removeAttribute('inert');
        });
      </script>
    `);

    const locateControls = fixture.locateRoleCardControls || legacyRoleCardControls;
    const controls = locateControls(page, "星弦");

    assert.equal(
      await controls.frontTrigger.count(),
      1,
      "the real front trigger must remain discoverable when visual headings are hidden",
    );
    await controls.frontTrigger.click();
    await controls.actions.getByRole("button", { name: "设为当前" }).waitFor();
  } finally {
    await browser.close();
  }
});
