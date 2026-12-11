import assert from "node:assert/strict";
import test from "node:test";
import { createController } from "./roleEditAvatarTestSupport.mjs";

test("status recovery clears the old poll warning and releases generation controls", () => {
  const f = createController({ enableEffects: true, avatarTaskError: "连接异常；将自动重试", avatarTask: { task_id: "live", state: "running", phase: "generating" } });
  assert.match(f.render().avatarError, /连接异常/);
  assert.match(f.render().avatarStatus, /任务状态暂未同步/);
  assert.equal(f.render().generationBusy, true);
  f.setTaskError(""); f.setTask({ task_id: "live", state: "succeeded", phase: "done", application_status: "applied" });
  assert.equal(f.render().avatarError, "");
  assert.equal(f.render().avatarStatus, "头像已自动应用");
  assert.equal(f.render().generationBusy, false);
});

test("clearing a poll error does not erase a separate manual action failure", async () => {
  const f = createController({ avatarStart: async () => { throw new Error("手动操作失败"); } });
  await f.render().handleGenerateAvatar(); f.setTaskError("轮询错误");
  assert.equal(f.render().avatarError, "手动操作失败");
  f.setTaskError(""); assert.equal(f.render().avatarError, "手动操作失败");
});


test("initial status loading and active phases lock reference and image editing", async () => {
  const f = createController({ taskStateLoaded: false });
  assert.equal(f.render().roleEditingLocked, true);
  await assert.rejects(f.render().handleUploadRoleReference(new File([], "test.png")), /当前资料只读/);
  for (const phase of ["queued", "preparing", "generating", "applying"]) {
    const active = createController({ avatarTask: { state: "running", phase } });
    assert.equal(active.render().roleEditingLocked, true);
    assert.equal(active.render().avatarBusy, true);
  }
});

test("two clicks before a render submit only one generation request", async () => {
  let calls = 0, finish;
  const f = createController({ avatarStart: () => { calls++; return new Promise(resolve => { finish = resolve; }); } });
  const view = f.render();
  const first = view.handleGenerateAvatar();
  await view.handleGenerateAvatar();
  assert.equal(calls, 1);
  assert.equal(f.render().roleEditingLocked, true);
  finish(); await first;
  assert.equal(f.render().roleEditingLocked, false);
});
