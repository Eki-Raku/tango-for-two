import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { startSQLiteHost } from "./sqlite-test-host.mjs";

const hosts = [];
const frontend = createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end('<!doctype html><html lang="zh-CN"><title>端侧传输验收</title></html>');
});

let browser;
try {
  frontend.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const address = frontend.address();
  assert.ok(address && typeof address !== "string", "test frontend requires a TCP port");
  const origin = `http://127.0.0.1:${address.port}`;
  const first = await startSQLiteHost(origin); hosts.push(first);
  const second = await startSQLiteHost(origin); hosts.push(second);
  const denied = await fetch(`${first.backend}/api/role/list`, {
    headers: { Origin: "http://127.0.0.1:1", Authorization: `Bearer ${first.token}` },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.has("access-control-allow-origin"), false);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(origin);

  const result = await page.evaluate(async ({ first, second }) => {
    async function api(host, path, input, token = host.token, method = input ? "POST" : "GET") {
      const response = await fetch(host.backend + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(input ? { "Content-Type": "application/json" } : {}),
        },
        body: input ? JSON.stringify(input) : undefined,
      });
      const { code, data } = await response.json();
      if (response.ok && code !== 200) throw new Error("unexpected API envelope");
      return { status: response.status, data };
    }
    async function nextEvent(scope, after, onOpen) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch(
          `${first.backend}/api/events/stream?${new URLSearchParams(scope)}`,
          {
            headers: {
              Authorization: `Bearer ${first.token}`,
              ...(after ? { "Last-Event-ID": after } : {}),
            },
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
          throw new Error("SSE handshake failed");
        }
        await onOpen?.();
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        try {
          let buffer = "";
          while (!buffer.includes("\n\n")) {
            const chunk = await reader.read();
            if (chunk.done) throw new Error("SSE ended before an event arrived");
            buffer += chunk.value;
          }
          const frame = buffer.split("\n\n", 1)[0];
          return {
            id: frame.match(/^id: (.+)$/m)?.[1],
            type: frame.match(/^event: (.+)$/m)?.[1],
            cancelled: JSON.parse(frame.match(/^data: (.+)$/m)[1]).payload.cancelled,
          };
        } finally {
          await reader.cancel();
        }
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    }

    const unauthenticated = await fetch(first.backend + "/api/role/list");
    const wrongToken = await api(first, "/api/role/list", null, second.token);
    const invalid = await fetch(first.backend + "/api/role/save", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${first.token}` },
      body: "{",
    });
    const invalidEnvelope = await invalid.json();
    const created = await api(first, "/api/role/save", {
      role_name: "端侧验收角色", source_work: "端侧传输测试", interaction_mode: "remote",
    });
    if (created.status !== 200) throw new Error(`role creation failed (${created.status})`);
    const role_id = created.data.role_id;
    const input = { role_id, client_operation_id: "e2e-first", user_input: "本机第一条消息" };
    const sent = await api(first, "/api/chat/send", input);
    if (sent.status !== 200) throw new Error(`chat send failed (${sent.status})`);
    const duplicate = await api(first, "/api/chat/send", input);
    const scope = { role_id, chapter_id: sent.data.chapter_id };
    const firstEvent = await nextEvent(scope, null, async () => {
      const stopped = await api(first, "/api/chat/stop", scope);
      if (!stopped.data?.cancelled) throw new Error("queued reply was not stopped");
    });
    const later = await api(first, "/api/chat/send", {
      role_id, client_operation_id: "e2e-next", user_input: "本机第二条消息",
    });
    if (later.status !== 200) throw new Error("later chat send failed");
    const laterStopped = await api(first, "/api/chat/stop", scope);
    if (!laterStopped.data?.cancelled) throw new Error("later reply was not stopped");
    const next = await nextEvent(scope, firstEvent.id);
    const today = await api(first, `/api/schedule/today?role_id=${role_id}`);
    const month = today.data.schedule_date.slice(0, 7);
    const future = new Date(`${month}-01T00:00:00Z`);
    future.setUTCMonth(future.getUTCMonth() + 1);
    const futureMonth = future.toISOString().slice(0, 7);
    const futurePath = `/api/schedule/calendar?role_id=${role_id}&month=${futureMonth}`;
    const futureBefore = await api(first, futurePath);
    const futureEnsure = await api(first, "/api/schedule/calendar/ensure", { role_id, month: futureMonth });
    const futureAfter = await api(first, futurePath);
    const calendarPath = `/api/schedule/calendar?role_id=${role_id}&month=${month}`;
    const calendarBefore = await api(first, calendarPath);
    const calendarQueued = await api(first, "/api/schedule/calendar/ensure", { role_id, month });
    let calendarReady = await api(first, calendarPath);
    const deadline = Date.now() + 6_000;
    while (calendarReady.data?.status === "pending" && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
      calendarReady = await api(first, calendarPath);
    }
    const calendarAgain = await api(first, "/api/schedule/calendar/ensure", { role_id, month });
    const otherCalendar = await api(second, calendarPath);
    const policyPath = `/api/relationship/policy?role_id=${role_id}`;
    const before = await api(first, policyPath);
    if (before.status !== 200) throw new Error(`relationship policy failed (${before.status})`);
    const enabled = await api(first, "/api/relationship/intimacy", {
      role_id,
      allow_intimate_relationship: true,
      expected_lineage_id: before.data.lineage_id,
      expected_boundary_version: before.data.boundary_version,
    }, first.token, "PUT");
    const preview = await api(first, "/api/relationship/lifecycle/preview", {
      role_id, op: "end_romantic",
    });
    if (preview.status !== 200) throw new Error(`relationship preview failed (${preview.status})`);
    const confirmation = {
      task_id: preview.data.task_id,
      confirmation_token: preview.data.confirmation_token,
    };
    const otherConfirmation = await api(second, "/api/relationship/lifecycle/execute", confirmation);
    const execution = await api(first, "/api/relationship/lifecycle/execute", confirmation);
    const replay = await api(first, "/api/relationship/lifecycle/execute", confirmation);
    const after = await api(first, policyPath);

    return {
      unauthenticated: unauthenticated.status,
      wrongToken: wrongToken.status,
      invalid: { status: invalid.status, code: invalidEnvelope.code, trace: invalidEnvelope.trace_id },
      sameAck: JSON.stringify(sent.data) === JSON.stringify(duplicate.data),
      roles: (await api(first, "/api/role/list")).data,
      history: (await api(first, "/api/chat/history", scope)).data,
      otherRoles: (await api(second, "/api/role/list")).data,
      otherHistoryStatus: (await api(second, "/api/chat/history", scope)).status,
      firstEvent, next,
      futureCalendar: {
        readStatus: futureBefore.status,
        status: futureBefore.data?.status,
        generation: futureBefore.data?.generation_version,
        ensureStatus: futureEnsure.status,
        unchanged: JSON.stringify(futureAfter) === JSON.stringify(futureBefore),
      },
      calendar: {
        before: calendarBefore.data?.status,
        queued: calendarQueued.data?.status,
        ready: calendarReady.data?.status,
        generation: calendarReady.data?.generation_version,
        repeatedGeneration: calendarAgain.data?.generation_version,
        entries: calendarReady.data?.days.find(day => day.date === today.data.schedule_date)?.entries
          .map(({ title, status }) => [title, status]),
        foreignStatus: otherCalendar.status,
      },
      relationship: {
        before: before.data.allow_intimate_relationship,
        enabled: enabled.data?.allow_intimate_relationship,
        otherConfirmation: otherConfirmation.status,
        completed: execution.data?.status,
        replayed: JSON.stringify(replay.data) === JSON.stringify(execution.data),
        after: after.data.allow_intimate_relationship,
        track: after.data.relationship_policy.relationship_track.type,
      },
    };
  }, { first: { backend: first.backend, token: first.token }, second: { backend: second.backend, token: second.token } });

  assert.equal(result.unauthenticated, 401);
  assert.equal(result.wrongToken, 401);
  assert.equal(result.invalid.status, 400);
  assert.equal(result.invalid.code, 40001);
  assert.match(result.invalid.trace, /^[0-9a-f]{32}$/);
  assert.equal(result.sameAck, true);
  assert.equal(result.roles.length, 1);
  assert.deepEqual(result.history.map(row => row.message).sort(), ["本机第一条消息", "本机第二条消息"]);
  assert.deepEqual(result.otherRoles, []);
  assert.equal(result.otherHistoryStatus, 409);
  for (const event of [result.firstEvent, result.next]) {
    assert.match(event.id, /^\d+$/);
    assert.equal(event.type, "humanized_reply_stopped");
    assert.equal(event.cancelled, true);
  }
  assert.ok(Number(result.next.id) > Number(result.firstEvent.id));
  assert.deepEqual(result.futureCalendar, {
    readStatus: 200, status: "missing", generation: 0, ensureStatus: 400, unchanged: true,
  });
  const { before, queued, entries, ...publishedCalendar } = result.calendar;
  assert.ok(["missing", "pending", "ready"].includes(before));
  assert.ok(["pending", "ready"].includes(queued));
  assert.equal(entries?.length, 1);
  assert.equal(entries[0][0], "图书馆整理");
  assert.ok(["confirmed", "completed"].includes(entries[0][1]));
  assert.deepEqual(publishedCalendar, {
    ready: "ready",
    generation: 1, repeatedGeneration: 1,
    foreignStatus: 409,
  });
  assert.deepEqual(result.relationship, {
    before: false, enabled: true, otherConfirmation: 409,
    completed: "completed", replayed: true, after: false, track: "companion",
  });
  console.log("SQLite HTTP 契约通过，覆盖隔离写入、SSE 续读、当月补齐、拒绝未来月历手动生成及关系状态");
} finally {
  try {
    await browser?.close();
  } finally {
    await Promise.all(hosts.map(host => host.stop()));
    await new Promise(resolve => frontend.close(resolve));
  }
}
