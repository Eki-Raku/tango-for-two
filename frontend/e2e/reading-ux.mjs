import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import tailwindcss from '@tailwindcss/vite';

// 隔离组件行为回归；正常应用页面另由合成 HTTP 夹具核验。
const root = fileURLToPath(new URL('..', import.meta.url));
const output = process.env.T2_READING_UX_EVIDENCE_DIR || `${root}/output/playwright/reading-ux`;
const diaryOnly = process.env.T2_READING_UX_SURFACE === 'diary';
await mkdir(output, { recursive: true });
const server = await createServer({
  define: { "import.meta.env.VITE_T2_BACKEND_URL": JSON.stringify("https://isolated-reading.invalid") },
  configFile: false, envDir: false, root, cacheDir: 'node_modules/.vite/reading-ux',
  resolve: { dedupe: ['react', 'react-dom'], alias: { '~': `${root}/app` } },
  optimizeDeps: { include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react-router', 'radix-ui', 'lucide-react', 'zustand', 'framer-motion', 'd3-force', 'react-day-picker', 'react-day-picker/locale'] },
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [tailwindcss(), { name: 'reading-fixture', configureServer(vite) {
    vite.middlewares.use('/reading-fixture', (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/e2e/reading-ux.fixture.tsx"></script></html>');
    });
  } }],
});
let browser;
const result = { mode: 'isolated synthetic component fixture', checks: [], errors: [] };
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ timezoneId: 'Pacific/Apia', viewport: { width: 1180, height: 757 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => result.errors.push(error.message));
  await page.route('https://**', route => route.abort());
  await page.goto(`${server.resolvedUrls.local[0]}reading-fixture${diaryOnly ? '?surface=diary' : ''}`);
  if (!diaryOnly) {
  const search = page.getByRole('textbox', { name: '搜索记忆', exact: true });
  const openDetail = page.getByRole('button', { name: '查看详情', exact: true });
  await page.getByRole('button', { name: '搜索记忆', exact: true }).click();
  await search.fill('不存在');
  await page.getByText('没有匹配的记忆。', { exact: true }).waitFor();
  await search.fill('特质');
  const trigger = page.getByRole('button', { name: /^聚焦并打开记忆：/ }).first();
  await trigger.waitFor();
  assert.doesNotMatch(await trigger.textContent(), /workshop|trait/);
  await trigger.click();
  await openDetail.click();
  const close = page.getByRole('button', { name: '关闭记忆详情', exact: true });
  const body = page.getByLabel('记忆正文与来源', { exact: true });
  await close.waitFor();
  assert.ok(await body.textContent().then(text => text.includes('正文末尾')));
  assert.doesNotMatch(await body.textContent(), /不能替代完整正文的摘要/);
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const closeRect = await close.boundingBox();
  assert.ok(closeRect.y >= 0 && closeRect.y + closeRect.height <= 757);
  await page.keyboard.press('Escape');
  await close.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-preview-open-detail'));
  result.checks.push('Chinese label search, no-result state, full long body, fixed close, Escape and preview focus return');

  await search.fill('短记忆'); await trigger.click();
  await openDetail.click();
  await body.getByText('合成短正文', { exact: true }).waitFor();
  const sources = page.getByRole('button', { name: '查看来源', exact: true });
  await sources.click(); await page.getByRole('button', { name: '读取来源中', exact: true }).waitFor();
  await page.evaluate(() => window.reading.sources.at(-1).finish(0));
  await page.getByText('这条记忆没有登记对话来源。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '收起来源', exact: true }).click();
  await sources.click(); await page.evaluate(() => window.reading.sources.at(-1).finish(null));
  await page.getByText('来源请求失败，可以重新打开详情后重试。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '收起来源', exact: true }).click();
  await sources.click(); await page.evaluate(() => window.reading.sources.at(-1).finish(2));
  await page.getByText('2 条来源消息', { exact: true }).waitFor();
  await page.getByRole('button', { name: '纠正记忆', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-memory-summary-editor"));
  await page.getByRole('textbox', { name: '记忆正文', exact: true }).fill('未保存草稿');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-memory-edit-trigger'));
  await body.getByText('合成短正文', { exact: true }).waitFor();
  await page.getByRole('button', { name: '让 TA 忘记这件事', exact: true }).click();
  await page.getByRole('heading', { name: '确认永久遗忘？', exact: true }).waitFor();
  await page.getByRole('button', { name: '保留记忆', exact: true }).click();
  await page.getByRole('heading', { name: '确认永久遗忘？', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await close.isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.reading.writes), []);
  result.checks.push('Short memory, source loading/empty/failure/present, edit cancellation focus, nested forget cancellation without writes');

  await page.getByRole('button', { name: '收起来源', exact: true }).click();
  await sources.click();
  const stale = await page.evaluate(() => window.reading.sources.length - 1);
  await page.evaluate(() => window.reading.selectMemory(101));
  await openDetail.click();
  await page.evaluate(i => window.reading.sources[i].finish(9), stale);
  assert.equal(await page.getByText('9 条来源消息', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '查看来源', exact: true }).click();
  const oldRole = await page.evaluate(() => window.reading.sources.length - 1);
  await page.evaluate(() => window.reading.switchRole());
  await page.evaluate(i => window.reading.sources[i].finish(8), oldRole);
  await page.getByRole('button', { name: '搜索记忆', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索记忆', exact: true }).fill('短记忆');
  await trigger.click();
  await openDetail.click();
  await page.getByRole('dialog').getByRole('heading', { name: '合成角色2短记忆', exact: true }).waitFor();
  assert.equal(await page.getByText('8 条来源消息', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  const node = page.locator('[data-node-id="202"]');
  await node.focus(); await page.keyboard.press('Enter'); await openDetail.waitFor();
  await openDetail.press('Enter'); await close.waitFor();
  await page.keyboard.press('Escape'); await close.waitFor({ state: 'hidden' });
  await openDetail.press('Escape');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-node-id') === '202');
  result.checks.push('Late sources ignored after memory/role changes; node Enter/Escape restores node focus');

  await page.evaluate(() => document.documentElement.style.fontSize = '32px');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-memory-node] text')).fontSize === '28px');
  await page.evaluate(() => document.documentElement.style.fontSize = '16px');
  await page.evaluate(() => window.reading.loadingMemory(true));
  await page.getByText('正在加载记忆图谱', { exact: true }).waitFor();
  await page.evaluate(() => window.reading.loadingMemory(false));
  await page.evaluate(() => window.reading.emptyMemory());
  await page.getByText('还没有当前有效记忆', { exact: true }).waitFor();
  result.checks.push('Memory loading and empty graph states');
  }

  for (const width of [390, 800, 1180]) {
    await page.setViewportSize({ width, height: 757 });
    await page.evaluate(() => window.reading.surface('diary'));
    await page.getByRole('article', { name: '所选日期日记', exact: true }).getByRole('heading', { name: /2026年10月18日/ }).waitFor();
    for (const zoom of [1, 2]) {
      await page.evaluate(zoom => document.documentElement.style.fontSize = `${16 * zoom}px`, zoom);
      const status = page.getByText('今天暂无可查看的日记。', { exact: true });
      const rect = await status.boundingBox();
      assert.ok(rect.y >= 0 && rect.y + rect.height < 757, `diary first screen at ${width}, font ${zoom}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    }
    await page.evaluate(() => document.documentElement.style.fontSize = '16px');
    await page.screenshot({ path: `${output}/component-diary-${width}.png` });
  }
  await page.evaluate(() => window.reading.selectDate('2026-10-17'));
  await page.getByText('正在读取日记…', { exact: true }).waitFor();
  await page.evaluate(() => window.reading.selectDate('2026-10-16'));
  await page.waitForFunction(() => window.reading.diaries.length >= 2);
  await page.evaluate(() => window.reading.diaries.at(-1).finish('当前日记正文'));
  await page.getByText('当前日记正文', { exact: true }).waitFor();
  await page.evaluate(() => window.reading.diaries.at(-2).finish('旧日记不能覆盖'));
  assert.equal(await page.getByText('旧日记不能覆盖', { exact: true }).count(), 0);
  await page.evaluate(() => window.reading.selectDate('2026-10-17'));
  await page.waitForFunction(() => window.reading.diaries.length >= 3);
  await page.evaluate(() => window.reading.diaries.at(-1).finish(null));
  await page.getByRole('alert').waitFor();
  await page.evaluate(() => window.reading.selectDate('2026-10-18'));
  await page.evaluate(() => window.reading.invalidateDiary());
  await page.getByText('记忆纠正后，这天的日记已失效。旧版本仍保留。', { exact: true }).waitFor();
  result.checks.push('Diary first-screen status 390/800/1180 and 200% font; latest-day response wins, failure and invalidated states');
  await page.setViewportSize({ width: 1180, height: 757 });
  await page.getByRole('button', { name: /选择年月，当前/ }).click();
  await page.getByRole('textbox', { name: '日记年份' }).fill('2011');
  await page.getByRole('combobox', { name: '日记月份' }).click();
  await page.getByRole('option', { name: '12月', exact: true }).click();
  await page.getByRole('button', { name: '跳转到年月' }).click();
  const dec30 = page.locator('[data-day="2011-12-30"] button');
  await dec30.click();
  await page.getByRole('heading', { name: '2011年12月30日 星期五' }).waitFor();
  assert.equal(await dec30.getAttribute('data-selected-single'), 'true');
  result.checks.push('Device in Apia can select and read Friday December 30 2011 in the role calendar');
  await page.clock.setFixedTime(new Date("2012-01-03T12:00:00Z"));
  await page.evaluate(() => window.reading.surface("chat-calendar"));
  await page.getByRole('button', { name: '上一月', exact: true }).click();
  await page.locator('[data-day="2011-12-30"] button').click();
  await page.getByLabel('定位消息').getByText('731', { exact: true }).waitFor();
  result.checks.push("Chat calendar selected the role's December 30 and opened the matching message");



  if (!diaryOnly) {
  await page.evaluate(() => window.reading.surface('relationship'));
  await page.getByRole('button', { name: /^打开关系状态/ }).click();
  const feelings = page.getByRole('region', { name: 'TA 现在', exact: true });
  await feelings.getByText('还有点拘谨', { exact: true }).waitFor();
  assert.deepEqual(await feelings.getByRole('term').allTextContents(), ['心情', '对你', '相处']);
  await page.getByRole('region', { name: '相处记录', exact: true }).getByText('0 条', { exact: true }).waitFor();
  const settings = page.getByRole('link', { name: '关系与陪伴设置', exact: true });
  assert.equal(await settings.getAttribute('href'), '/capabilities/2?panel=preferences');
  await page.screenshot({ path: `${output}/component-relationship-1180.png` });
  await settings.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="夹具链接目标"]')?.textContent === '/capabilities/2?panel=preferences');
  result.checks.push('Relationship feeling labels, recorded chat count and role-scoped preferences link');
  }
  assert.deepEqual(result.errors, []);
} catch (error) {
  if (browser) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: `${output}/component-failure.png` });
  result.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
  await writeFile(`${output}/component-result.json`, JSON.stringify(result, null, 2));
}
console.log(JSON.stringify(result, null, 2));
