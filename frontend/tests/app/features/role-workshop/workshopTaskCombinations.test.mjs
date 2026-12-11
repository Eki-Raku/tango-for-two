import assert from "node:assert/strict";
import test from "node:test";

import {
  initialTaskState,
  workshopTaskReducer,
} from "../../../../app/features/role-workshop/useWorkshopTaskReducer.ts";
import { resumeTask } from "../../../../app/features/role-workshop/taskPolling.ts";
import {
  createFreshDraft,
  loadDraft,
  saveDraft,
  storageKey,
} from "../../../../app/features/role-workshop/draftStore.ts";

class MemStorage {
  constructor() { this.data = new Map(); }
  getItem(k) { return this.data.has(k) ? this.data.get(k) : null; }
  setItem(k, v) { this.data.set(k, String(v)); }
  removeItem(k) { this.data.delete(k); }
}

const ACCOUNT_SCOPE = JSON.stringify(["https://api.game.example", "account-comb-test"]);

test("F1.1: 正常恢复入口通过 RESUME_REQUESTED 建立新票据，后续 POLL_OK 正常更新", async () => {
  let state = { ...initialTaskState };
  const dispatch = (action) => {
    state = workshopTaskReducer(state, action);
  };

  const fakeApi = {
    getTask: async (taskId) => ({
      status: "ok",
      data: {
        task_id: taskId,
        state: "running",
        phase: "fan_out",
        shards: [],
      },
    }),
  };

  const outcome = await resumeTask(fakeApi, "task-recover-1", "profile", dispatch, 1);
  assert.equal(outcome.restored, true);
  assert.equal(outcome.permanentError, false);
  assert.equal(state.ticket, 1);
  assert.equal(state.taskId, "task-recover-1");
  assert.equal(state.isResuming, false);
  assert.equal(state.envelope?.task_id, "task-recover-1");
  assert.equal(state.envelope?.state, "running");
});

test("F1.2: 旧恢复 404 在新操作 B 开始后迟到，RESET 被拒绝，不清除新任务 B", async () => {
  let state = { ...initialTaskState };
  const dispatch = (action) => {
    state = workshopTaskReducer(state, action);
  };

  let resolveGetTask;
  const delayedApi = {
    getTask: () =>
      new Promise((resolve) => {
        resolveGetTask = resolve;
      }),
  };

  // 1. 恢复旧任务 A（ticket = 1）
  const resumePromise = resumeTask(delayedApi, "task-old-A", "profile", dispatch, 1);
  assert.equal(state.ticket, 1);
  assert.equal(state.taskId, "task-old-A");
  assert.equal(state.isResuming, true);

  // 2. 在恢复请求在飞期间，用户开始新任务 B（ticket = 2）
  dispatch({ type: "START_REQUESTED", ticket: 2, kind: "profile" });
  assert.equal(state.ticket, 2);
  assert.equal(state.isStarting, true);
  dispatch({ type: "INIT", taskId: "task-new-B", kind: "profile", ticket: 2 });
  dispatch({
    type: "POLL_OK",
    envelope: { task_id: "task-new-B", state: "running", phase: "fan_out", shards: [] },
    ticket: 2,
  });
  assert.equal(state.taskId, "task-new-B");

  // 3. 旧恢复 A 的 404 迟到返回
  resolveGetTask({
    status: "error",
    error_code: "WS-1101",
    error_message: "task not found",
  });
  const outcome = await resumePromise;
  assert.equal(outcome.permanentError, true);

  // 4. 验证任务 B 未被旧 A 的 RESET 清空，ticket 未倒退
  assert.equal(state.ticket, 2);
  assert.equal(state.taskId, "task-new-B");
  assert.equal(state.envelope?.task_id, "task-new-B");
});

test("F1.3: 显式重置后迟到的旧 poll 成功响应被丢弃，不会使状态变为空 taskId 的 busy", () => {
  let state = { ...initialTaskState };
  const dispatch = (action) => {
    state = workshopTaskReducer(state, action);
  };

  // 启动任务 A（ticket = 1）
  dispatch({ type: "START_REQUESTED", ticket: 1, kind: "profile" });
  dispatch({ type: "INIT", taskId: "task-A", kind: "profile", ticket: 1 });

  // 用户显式重置或丢弃草稿（ticket = 2）
  dispatch({ type: "RESET", ticket: 2 });
  assert.equal(state.ticket, 2);
  assert.equal(state.taskId, null);

  // 任务 A 的旧 POLL_OK 迟到
  dispatch({
    type: "POLL_OK",
    envelope: { task_id: "task-A", state: "running", phase: "fan_out", shards: [] },
    ticket: 1,
  });

  // 校验旧 poll 被拒绝，state 保持重置状态
  assert.equal(state.taskId, null);
  assert.equal(state.envelope, null);
  assert.equal(state.ticket, 2);
});

test("a draft with no creation token cannot be replayed or rewritten", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.stage = 3;
  delete draft.creationToken;
  const key = storageKey(ACCOUNT_SCOPE);
  const raw = JSON.stringify(draft);
  storage.setItem(key, raw);

  assert.equal(loadDraft(storage, ACCOUNT_SCOPE), null);
  assert.equal(storage.getItem(key), raw);
});

test("F2.2: creationReceipt 正确保存并在草稿标准化中保留回执", () => {
  const storage = new MemStorage();
  const draft = createFreshDraft();
  draft.stage = 3;
  draft.name = "已创建角色草稿";
  draft.creationReceipt = { characterId: 101, name: "已创建角色草稿" };

  saveDraft(storage, draft, ACCOUNT_SCOPE);
  const loaded = loadDraft(storage, ACCOUNT_SCOPE);
  assert.deepEqual(loaded?.creationReceipt, { characterId: 101, name: "已创建角色草稿" });
});
