/** 从已验收 T² 路径生成运行资产；原生容器格式沿用 Tauri icon。 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { Resvg } from "@resvg/resvg-js";
import { loadPublicBrand } from "../../frontend/scripts/public-brand.mjs";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(appRoot, "..");
const require = createRequire(import.meta.url);
const geometry = JSON.parse(readFileSync(resolve(appRoot, "brand/t2-mark.json"), "utf8"));
const brand = loadPublicBrand();
const { ink, paper, coral } = geometry.palette;
const escapeXml = (value) => String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const paths = (color, micro = false) => `<g fill="${color}">${Object.values(micro ? geometry.microPaths : geometry.paths).map(d => `<path d="${d}"/>`).join("")}</g>`;
const svg = (body, box = "0 0 1024 1024") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" role="img" aria-label="${escapeXml(brand.public_name)}"><title>${escapeXml(brand.public_name)} · T²</title>${body}</svg>\n`;
const save = (relative, bytes) => { const target = resolve(repo, relative); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes); };
const raster = (source, width) => new Resvg(source, { fitTo: { mode: "width", value: width } }).render().asPng();
const appIcon = svg(`<rect width="1024" height="1024" fill="${coral}"/><g transform="translate(192 259.5) scale(1.25)">${paths(paper)}</g>`);
const badge = svg(`<rect width="1024" height="1024" rx="184" fill="${coral}"/><g transform="translate(192 259.5) scale(1.25)">${paths(paper)}</g>`);
// 桌面 ICNS/ICO 自带圆角与透明外边距；主页/Android 原料保留不透明方形供平台裁切。
const desktopIcon = svg(`<g transform="translate(64 64) scale(.875)"><rect width="1024" height="1024" rx="184" fill="${coral}"/><g transform="translate(192 259.5) scale(1.25)">${paths(paper)}</g></g>`);
const mono = (color) => svg(`<g transform="translate(64 54)">${paths(color)}</g>`, "0 0 640 512");
const microIcon = (background) => svg(`<rect width="16" height="16" rx="3" fill="${background}"/>${paths(paper, true)}`, "0 0 16 16");
const favicon = microIcon(ink);
const foreground = svg(`<g transform="translate(27.12 32.79) scale(.105)">${paths(paper)}</g>`, "0 0 108 108");

save("app/src-tauri/app-icon.svg", desktopIcon);
save("frontend/public/logo.svg", badge);
save("frontend/public/logo-mono.svg", mono(ink));
save("frontend/public/logo-white.svg", mono("#FFFFFF"));
save("frontend/public/favicon.svg", favicon);
save("frontend/public/favicon-unread.svg", microIcon(coral));
for (const size of [16, 32, 48]) save(`frontend/public/brand/favicon-${size}.png`, raster(favicon, size));
for (const size of [180, 192, 512]) save(`frontend/public/brand/app-${size}.png`, raster(appIcon, size));
// 分享图也使用同一已验收轮廓，避免平台无法解析 SVG 分享封面。
const share = svg(`<rect width="1200" height="630" fill="${paper}"/><g transform="translate(344 113)">${paths(ink)}</g>`, "0 0 1200 630");
save("frontend/public/brand/share.png", raster(share, 1200));
save("frontend/public/site.webmanifest", JSON.stringify({
  id: "/", name: brand.public_name, short_name: brand.short_name, start_url: "/", scope: "/",
  display: "browser", background_color: paper, theme_color: paper,
  icons: [192, 512].flatMap(size => ["any", "maskable"].map(purpose => ({ src: `/brand/app-${size}.png`, sizes: `${size}x${size}`, type: "image/png", purpose }))),
}, null, 2) + "\n");

const temporary = mkdtempSync(resolve(tmpdir(), "t2-brand-icons-"));
try {
  const cli = resolve(dirname(require.resolve("@tauri-apps/cli/package.json")), "tauri.js");
  execFileSync(process.execPath, [cli, "icon", resolve(appRoot, "src-tauri/app-icon.svg"), "--output", temporary, "--ios-color", coral], { stdio: "pipe" });
  for (const name of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.icns", "icon.ico"]) {
    copyFileSync(resolve(temporary, name), resolve(appRoot, "src-tauri/icons", name));
  }
  // ICO 的每个尺寸来自光学校正版，不能复用大尺寸应用图标缩略图。
  const sizes = [16, 24, 32, 48, 64];
  const frames = sizes.map(size => raster(favicon, size));
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const at = 6 + i * 16;
    header[at] = size; header[at + 1] = size;
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(frames[i].length, at + 8); header.writeUInt32LE(offset, at + 12);
    offset += frames[i].length;
  });
  save("frontend/public/favicon.ico", Buffer.concat([header, ...frames]));
} finally { rmSync(temporary, { recursive: true, force: true }); }

// Android 沿用仓库的受管资源同步器；保留 XML 前景以覆盖旧 drawable-v24。
const android = "app/src-tauri/icons/android";
for (const [density, scale] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  save(`${android}/mipmap-${density}/ic_launcher.png`, raster(appIcon, 48 * scale));
  const round = svg(`<defs><clipPath id="round"><circle cx="512" cy="512" r="512"/></clipPath></defs><g clip-path="url(#round)"><rect width="1024" height="1024" fill="${coral}"/><g transform="translate(192 259.5) scale(1.25)">${paths(paper)}</g></g>`);
  save(`${android}/mipmap-${density}/ic_launcher_round.png`, raster(round, 48 * scale));
  save(`${android}/mipmap-${density}/ic_launcher_foreground.png`, raster(foreground, 108 * scale));
}
save(`${android}/values/ic_launcher_background.xml`, `<?xml version="1.0" encoding="utf-8"?>\n<resources><color name="ic_launcher_background">${coral}</color></resources>\n`);
save(`${android}/drawable/ic_launcher_foreground.xml`, `<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108"><group android:translateX="27.12" android:translateY="32.79" android:scaleX="0.105" android:scaleY="0.105">${Object.values(geometry.paths).map(d => `<path android:fillColor="${paper}" android:pathData="${d}"/>`).join("")}</group></vector>\n`);
const adaptive = `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/ic_launcher_background"/><foreground android:drawable="@drawable/ic_launcher_foreground"/></adaptive-icon>\n`;
for (const name of ["ic_launcher.xml", "ic_launcher_round.xml"]) save(`${android}/mipmap-anydpi-v26/${name}`, adaptive);
console.info("[brand] Web、主页图标、桌面与 Android 运行资产已由已验收 T² 源稿生成");
