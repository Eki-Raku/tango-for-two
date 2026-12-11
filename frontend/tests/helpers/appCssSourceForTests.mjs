// 拼接读取 app.css 及其物理拆分子文件，供源码契约测试统一调用。
//
// app.css 的 @layer components 已拆至 styles/ 下的组件层文件。组件层先经
// styles/app-components.css（兼容 barrel）按功能域连续切分为 3 个子文件：
//   components-base.css      基础 surface / chat 气泡 / memory 图谱 / role-card
//   components-workshop.css  Workshop v2（step1/2/3、reference、memory wall 等）
//   components-hud.css       HUD 导航 / mobile-floating-nav / t2-skeleton / role-saves
// 契约测试原本 readFileSync("app.css") 断言的样式内容现在分布在这些文件中；
// 本助手按 app-components.css 的 @import 顺序（即原源码顺序，亦即层叠顺序）
// 拼接它们，使既有断言（无论正向 match 还是反向 doesNotMatch）在拼接语义下
// 依然成立。新增/调整子文件时必须同步本清单并保持顺序。
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOCAL_IMPORT_PATTERN = /^\s*@import\s+["'](\.[^"']+)["'][^;]*;/gm;

export function readCssSource(path, seen = new Set()) {
  const absolutePath = path instanceof URL ? fileURLToPath(path) : resolve(path);
  if (seen.has(absolutePath)) return "";
  seen.add(absolutePath);
  const source = readFileSync(absolutePath, "utf8");
  return source.replace(LOCAL_IMPORT_PATTERN, (_statement, importPath) =>
    readCssSource(resolve(dirname(absolutePath), importPath), seen),
  );
}

export function readAppCssSource() {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../app");
  return readCssSource(resolve(appRoot, "app.css"));
}
