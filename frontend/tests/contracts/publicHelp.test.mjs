import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const app = fileURLToPath(new URL("../../app/", import.meta.url));
// 月度事件详情是业务预览，不是帮助说明；未在本轮重写其设计。
const businessPreviews = new Set(["pages/TodaySchedule/RoleWorldline.tsx"]);
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".tsx") ? [join(dir, entry.name)] : []);
}
function bypasses(code, path) {
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  function walk(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
      const value = name => attrs.find(attr => attr.name.getText(source) === name)?.initializer;
      const isString = (name, text) => { const attr = value(name); return attr && ts.isStringLiteral(attr) && attr.text === text; };
      if (tag === "CircleHelp" || tag === "HelpCircle" || (tag === "WorkshopIcon" && isString("name", "circle-help"))) {
        found.push(`${path}: help icon must be owned by components/ui/t2-help.tsx`);
      }
      if (isString("role", "tooltip") && !businessPreviews.has(path)) found.push(`${path}: use public help instead of a local tooltip`);
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  return found;
}

test("帮助问号和说明浮层统一由公共 UI 拥有；业务详情预览单独保留", () => {
  const violations = files(app).flatMap(file => {
    const path = relative(app, file).replaceAll("\\", "/");
    return path === "components/ui/t2-help.tsx" ? [] : bypasses(readFileSync(file, "utf8"), path);
  });
  assert.deepEqual(violations, []);
});

test("治理能识别真实同类旁路，不拦截操作 title 或业务标题 props", () => {
  assert.equal(bypasses('<span title="说明"><WorkshopIcon name="circle-help" /></span>', "sample.tsx").length, 1);
  assert.equal(bypasses('<div role="tooltip">说明</div>', "sample.tsx").length, 1);
  assert.deepEqual(bypasses('<T2Button title="编辑"/><ThemedDialog title="确认"/>', "sample.tsx"), []);
});

test("公共帮助无原生 title；工坊只保留兼容适配器", () => {
  const help = readFileSync(join(app, "components/ui/t2-help.tsx"), "utf8");
  const adapter = readFileSync(join(app, "features/role-workshop/components/WorkshopHelp.tsx"), "utf8");
  const immersion = readFileSync(join(app, "features/role-workshop/components/ImmersionToggle.tsx"), "utf8");
  assert.doesNotMatch(help, /\btitle\s*=/);
  assert.match(adapter, /<T2Help\b/);
  assert.doesNotMatch(adapter, /useState|useEffect|role="tooltip"/);
  assert.match(immersion, /<InteractionModePicker\b/);
  const modePicker = readFileSync(join(app, "components/role/InteractionModePicker.tsx"), "utf8");
  assert.match(modePicker, /<T2Help\b/);
  assert.doesNotMatch(immersion, /\btitle\s*=/);
});
