import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** 读取 app 下的源码文本。 */
const read = (path) => readFileSync(new URL(`../../../../app/${path}`, import.meta.url), "utf8");

test("D1 / G-C10：头像是精切直角方块，不再使用圆形或切角 polygon", () => {
  const css = read("styles/t2/controls.css");
  assert.match(css, /\.t2-avatar-cut\s*\{[\s\S]*?border-radius:\s*var\(--t2-radius\)/);
  assert.doesNotMatch(css, /\.t2-avatar-cut\s*\{[\s\S]*?clip-path:\s*polygon\(/);
  const avatar = read("components/ui/avatar.tsx");
  assert.match(avatar, /t2-avatar-cut group\/avatar/);
  assert.doesNotMatch(avatar, /data-slot="avatar"[\s\S]*?rounded-full[\s\S]*?function AvatarImage/);
  for (const path of ["components/chat/ChatMessageAvatar.tsx", "pages/Capabilities/Capabilities.tsx", "pages/RoleEdit/RoleEditView.tsx"]) {
    const source = read(path);
    assert.doesNotMatch(source, /ring-1 ring-\[var\(--t2-line-strong\)\]/, `${path} 保留纯正描边边界`);
  }
});
