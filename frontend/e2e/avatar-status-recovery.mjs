// UX-004-B：真实编辑视图配合一次受控状态读取失败，不发模型/图片服务请求。
import assert from "node:assert/strict";

export async function openMediaSection(page) {
  await page.getByRole("tab", { name: "图片与表情", exact: true }).click();
  await page.getByRole("region", { name: "角色图片", exact: true }).waitFor();
}

export async function exerciseAvatarStatusRecovery(browser, baseUrl, output) {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1180, height: 1000 }, hasTouch: mobile, isMobile: mobile });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    try {
      await page.route("https://**", route => route.abort());
      await page.goto(`${baseUrl}role-media-fixture`);
      await openMediaSection(page);
      await page.getByRole("button", { name: "生成图片", exact: true }).click();
      await page.getByRole("button", { name: "开始生成", exact: true }).click();
      await page.getByRole("button", { name: "后台处理中…", exact: true }).waitFor();
      await page.evaluate(() => window.roleMedia.failNextStatus());
      await page.getByText("任务状态暂未同步；后台任务不会因离开页面取消", { exact: true }).first().waitFor();
      await page.getByText(/合成状态读取暂时失败/).first().waitFor();
      assert.equal(await page.getByRole("button", { name: "后台处理中…", exact: true }).isEnabled(), false);
      // 后台完成没有发 focus/online/started 事件，也不刷新或重挂载页面。
      await page.evaluate(() => window.roleMedia.finish());
      await page.getByText("头像已自动应用", { exact: true }).first().waitFor();
      await page.waitForFunction(() => window.roleMedia.currentRevision() === 1);
      assert.equal(await page.getByText(/合成状态读取暂时失败|任务状态暂未同步/).count(), 0);
      assert.equal(await page.getByRole("button", { name: "开始生成", exact: true }).isEnabled(), true);
      await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: "调整裁剪", exact: true }).isEnabled(), true);
      assert.equal(await page.getByRole("button", { name: "上传图片", exact: true }).isEnabled(), true);
      assert.equal(await page.evaluate(() => window.roleMedia.generationRequests()), 1);
      const reads = await page.evaluate(() => window.roleMedia.statusReads().filter(row => row.roleId === 1));
      const failures = reads.filter(row => row.failed);
      assert.equal(failures.length, 2, "当前编辑页与跨路由监听均经历一次读取失败");
      const lastFailure = failures.at(-1).at;
      const recoveredRead = reads.find(row => !row.failed && row.at > lastFailure);
      assert.ok(recoveredRead && recoveredRead.at - lastFailure >= 3500, `失败后按有界退避轮询恢复，没有高频重读 ${JSON.stringify(reads)}`);
      // 终态后留出超过一个普通轮询周期，证明不再持续查询。
      const count = reads.length;
      await page.waitForTimeout(2300);
      assert.equal(await page.evaluate(() => window.roleMedia.statusReads().filter(row => row.roleId === 1).length), count);
      await page.screenshot({ path: `${output}/${mobile ? "mobile" : "desktop"}-status-recovered.png`, fullPage: true });
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
  console.log("PASS: UX-004-B desktop/mobile status failure recovers in place, clears warning, enables image actions, sends one generation request and stops terminal polling; synthetic I/O only.");
}
