import assert from "node:assert/strict";

export async function exerciseWorkshopRecovery(browser, origin, output) {
  const errors = [];
  for (const local of ["", "matching", "other-keep", "other-restore", "missing"]) {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**", route => route.abort());
    const taskId = local === "" ? "first" : local === "missing" ? "missing" : "field";
    const query = new URLSearchParams({ task_id: taskId });
    if (local.startsWith("other")) query.set("local", "other");
    if (local === "matching") query.set("local", "matching");
    try {
      await page.goto(`${origin}workshop-recovery-fixture?${query}`);
      if (local.startsWith("other")) {
        await page.getByRole("dialog", { name: "另有未完成的草稿" }).waitFor();
        await page.getByRole("button", { name: local === "other-keep" ? "保留当前草稿" : "恢复此任务", exact: true }).click();
      }
      if (local === "missing") {
        await page.getByText("任务不存在。当前草稿已保留。", { exact: true }).waitFor();
        assert.equal(await page.getByPlaceholder("输入角色名字").inputValue(), "");
      } else if (local === "" || local === "other-keep") {
        await page.getByPlaceholder("输入角色名字").waitFor();
        assert.equal(await page.getByPlaceholder("输入角色名字").inputValue(), local ? "另一角色" : "合成角色");
        assert.equal(await page.getByPlaceholder("输入作品名称").inputValue(), local ? "另一作品" : "合成作品");
        if (!local) await page.getByRole("button", { name: "跳过检索继续", exact: true }).waitFor();
      } else {
        await page.getByRole("heading", { name: "确认角色设定", exact: true }).waitFor();
        assert.equal(await page.getByRole("textbox", { name: "背景故事", exact: true }).inputValue(),
          local === "matching" ? "本机已修改背景" : "已有设定-background");
        const pager = page.getByRole("navigation", { name: "设定翻页" });
        for (const field of ["说话方式", "世界设定", "额外规则"]) {
          await pager.getByRole("button", { name: field, exact: true }).click();
        }
        assert.equal(await page.getByRole("textbox", { name: "额外规则", exact: true }).inputValue(), "已有设定-extra_rules");
        assert.equal(await page.getByRole("button", { name: "生成初始记忆", exact: true }).isEnabled(), true);
      }
      assert.deepEqual(await page.evaluate(() => window.workshopRecovery.requests()), [taskId]);
      assert.deepEqual(await page.evaluate(() => window.workshopRecovery.starts()), []);
      await page.screenshot({ path: `${output}/workshop-${local || "failed-first"}.png`, fullPage: true });
    } finally { await page.close(); }
  }
  for (const [taskId, width] of [["missing-channel", 390], ["paid-memory", 1180]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**", route => route.abort());
    try {
      await page.goto(`${origin}workshop-recovery-fixture?task_id=${taskId}`);
      const details = page.getByRole("region", { name: "生成任务详情" });
      const restore = details.getByRole("button", { name: "取回原候选" });
      if (taskId === "missing-channel") {
        await details.getByText(/当前暂无可用的模型服务线路.*费用尚未确认/).waitFor();
        assert.equal(await restore.count(), 0);
      } else {
        await details.getByText(/模型已返回.*已扣 0\.99 credits/).waitFor();
        assert.deepEqual(await page.evaluate(() => window.workshopRecovery.restores()), []);
        await restore.click();
        await page.getByText("原收据中的候选", { exact: true }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.workshopRecovery.restores()), [taskId]);
        await page.reload();
        await page.getByText("原收据中的候选", { exact: true }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.workshopRecovery.restores()), []);
      }
      assert.deepEqual(await page.evaluate(() => window.workshopRecovery.starts()), []);
      await page.screenshot({ path: `${output}/workshop-${taskId}.png`, fullPage: true });
    } finally { await page.close(); }
  }
  for (const scenario of ["quota", "forbidden", "interrupted"]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(15_000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**", route => route.abort());
    try {
      await page.goto(`${origin}workshop-recovery-fixture?case=${scenario}`);
      const continueDraft = page.getByRole("dialog", { name: "检测到未完成的草稿" }).getByRole("button", { name: "继续", exact: true });
      if (scenario === "quota") {
        await continueDraft.click();
        for (const label of ["是否允许形成亲密关系", "生成角色画像"]) {
          const group = page.getByRole("radiogroup", { name: label });
          const checked = group.getByRole("radio", { checked: true });
          const original = (await checked.locator("..").textContent()).trim();
          const alternative = (await group.getByRole("radio", { checked: false }).locator("..").textContent()).trim();
          await checked.focus();
          await page.keyboard.press("ArrowRight");
          await group.getByRole("radio", { checked: true, name: alternative, exact: true }).waitFor();
          await page.keyboard.press("ArrowLeft");
          await group.getByRole("radio", { checked: true, name: original, exact: true }).waitFor();
          await page.keyboard.press("Tab");
          assert.equal(await group.locator(":focus").count(), 0);
        }
        const create = page.getByRole("button", { name: "创建角色", exact: true });
        await create.click();
        await page.getByText("这次进度留不住，先别刷新页面").waitFor();
        await page.screenshot({ path: `${output}/workshop-quota-390.png`, fullPage: true });
        await page.waitForFunction(() => window.workshopRecovery.creates().length === 1);
        await create.click();
        await page.waitForFunction(() => window.workshopRecovery.creates().length === 2);
        const [first, second] = await page.evaluate(() => window.workshopRecovery.creates());
        assert.ok(first);
        assert.equal(first, second);
      } else {
        const retry = page.getByRole("button", { name: "重试读取进度" });
        await retry.waitFor();
        if (await continueDraft.isVisible()) await continueDraft.click();
        const reads = await page.evaluate(() => window.workshopRecovery.reads());
        assert.deepEqual(reads, Array(scenario === "forbidden" ? 1 : 3).fill("original-task"));
        const input = page.getByPlaceholder("输入角色名字");
        assert.equal(await input.isDisabled(), true);
        await page.screenshot({ path: `${output}/workshop-${scenario}-390.png`, fullPage: true });
        await retry.click();
        await page.waitForFunction(count => window.workshopRecovery.reads().length === count + 1, reads.length);
        assert.equal(await input.inputValue(), "合成角色");
        assert.deepEqual(await page.evaluate(() => window.workshopRecovery.starts()), []);
      }
    } finally { await page.close(); }
  }
  assert.deepEqual(errors, []);
  console.log("PASS: full WorkshopShell preserves existing drafts, retries original tasks after network or permission failures, and reuses the creation token with storage quota exhausted.");
}
