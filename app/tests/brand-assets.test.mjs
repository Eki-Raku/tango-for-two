import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { syncAndroidLauncherIcons } from "../scripts/prepare-tauri-android-transport.mjs";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"../..");
const bytes=path=>readFileSync(resolve(root,path));
const text=path=>bytes(path).toString("utf8");
const android="app/src-tauri/icons/android";
const geometry=JSON.parse(text("app/brand/t2-mark.json"));
function pngSize(path) {
  const data=bytes(path);
  assert.equal(data.subarray(1,4).toString(),"PNG");
  return [data.readUInt32BE(16),data.readUInt32BE(20)];
}
function decodePng(path,size) {
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}"><image width="${size}" height="${size}" xlink:href="data:image/png;base64,${bytes(path).toString('base64')}"/></svg>`).render().pixels;
}

test("网页、启动标志、原生源稿共享已验收路径，深浅变体无旧渐变",()=>{
  for(const d of Object.values(geometry.paths)) assert.ok(text("app/src-tauri/app-icon.svg").includes(d));
  for(const asset of ["logo.svg","logo-mono.svg","logo-white.svg"]){
    const source=text(`frontend/public/${asset}`);
    for(const d of Object.values(geometry.paths)) assert.ok(source.includes(d));
    assert.doesNotMatch(source, /linearGradient|radialGradient|<image/);
  }
  assert.ok(text("frontend/public/logo-mono.svg").includes(geometry.palette.ink));
  assert.ok(text("frontend/public/logo.svg").includes(geometry.palette.coral));
  assert.match(text("frontend/public/logo-white.svg"),/#FFFFFF/);
});

test("网页 manifest、iOS 主页图标和打包 PNG 尺寸完整",()=>{
  const manifest=JSON.parse(text("frontend/public/site.webmanifest"));
  assert.equal(manifest.name,"Tango for Two");
  for(const icon of manifest.icons){const size=Number(icon.sizes.split('x')[0]);assert.deepEqual(pngSize(`frontend/public${icon.src}`),[size,size]);}
  assert.deepEqual(pngSize("frontend/public/brand/app-180.png"),[180,180]);
  for(const [name,size] of [["32x32.png",32],["128x128.png",128],["128x128@2x.png",256]]) assert.deepEqual(pngSize(`app/src-tauri/icons/${name}`),[size,size]);
  assert.equal(bytes("app/src-tauri/icons/icon.icns").subarray(0,4).toString(),"icns");
  assert.equal(bytes("app/src-tauri/icons/icon.ico").readUInt16LE(2),1);
  assert.equal(decodePng("app/src-tauri/icons/128x128.png",128)[3],0,"桌面图标四角透明，避免不受平台裁切的方块");
});

test("浏览器 ICO 包含光学校正版的五个真实 PNG 帧",()=>{
  const ico=bytes("frontend/public/favicon.ico");
  assert.equal(ico.readUInt16LE(4),5);
  [16,24,32,48,64].forEach((size,i)=>{
    const entry=6+i*16, offset=ico.readUInt32LE(entry+12);
    assert.equal(ico[entry],size);
    assert.equal(ico.subarray(offset+1,offset+4).toString(),"PNG");
    assert.equal(ico.readUInt32BE(offset+16),size);
  });
  for(const path of Object.values(geometry.microPaths)) assert.ok(text("frontend/public/favicon.svg").includes(path));
});

test("Android 五密度尺寸、透明前景与 66dp 圆形安全区正确",()=>{
  for(const [density,scale] of Object.entries({mdpi:1,hdpi:1.5,xhdpi:2,xxhdpi:3,xxxhdpi:4})) {
    for(const name of ['ic_launcher','ic_launcher_round']) assert.deepEqual(pngSize(`${android}/mipmap-${density}/${name}.png`),[48*scale,48*scale]);
    assert.deepEqual(pngSize(`${android}/mipmap-${density}/ic_launcher_foreground.png`),[108*scale,108*scale]);
  }
  const pixels=decodePng(`${android}/mipmap-xxxhdpi/ic_launcher_foreground.png`,432);
  let visible=0;
  for(let y=0;y<432;y++) for(let x=0;x<432;x++) if(pixels[(y*432+x)*4+3]>128){
    visible++;assert.ok(Math.hypot(x+.5-216,y+.5-216)<=132,"前景不能被 66dp 圆形遮罩裁切");
  }
  assert.ok(visible>1000);assert.equal(pixels[3],0);
  const xml=text(`${android}/drawable/ic_launcher_foreground.xml`);
  for(const path of Object.values(geometry.paths)) assert.ok(xml.includes(path));
  assert.doesNotMatch(xml, /gradient|strokeColor/);
});

test("PWA maskable 位图主体在中央 80% 圆形安全区内",()=>{
  const pixels=decodePng("frontend/public/brand/app-512.png",512);
  for(let y=0;y<512;y++) for(let x=0;x<512;x++) {
    const at=(y*512+x)*4;
    assert.equal(pixels[at+3],255);
    if(pixels[at+1]>180) assert.ok(Math.hypot(x+.5-256,y+.5-256)<=204.8);
  }
});

test("真实 Android 品牌资源会覆盖旧限定前景，重复同步无改动",()=>{
  const target=mkdtempSync(resolve(tmpdir(),"t2-brand-sync-test-"));
  try {
    mkdirSync(resolve(target,"drawable-v24"));
    writeFileSync(resolve(target,"drawable-v24/ic_launcher_foreground.xml"),"old-mark");
    const options={iconSourceRoot:resolve(root,android),androidResRoot:target};
    const changes=syncAndroidLauncherIcons(options);
    assert.ok(changes.includes("drawable-v24/ic_launcher_foreground.xml"));
    assert.equal(readFileSync(resolve(target,"drawable-v24/ic_launcher_foreground.xml"),"utf8"),text(`${android}/drawable/ic_launcher_foreground.xml`));
    assert.deepEqual(syncAndroidLauncherIcons(options),[]);
  } finally {rmSync(target,{recursive:true,force:true});}
});
