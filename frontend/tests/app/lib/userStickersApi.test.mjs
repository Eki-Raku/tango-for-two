import assert from "node:assert/strict";
import test from "node:test";
import { userStickerApi, chatApi } from "../../../app/lib/api.ts";
import { clearStoredAuthTokens, setStoredAuthTokens } from "../../../app/lib/auth-tokens.ts";

const BACKEND = "https://stickers-api.example.test";
const sendScope = clientOperationId => ({ expectedSessionId: "synthetic-sticker-session", clientOperationId });
test.beforeEach(() => {
  const values = new Map();
  globalThis.window = new EventTarget();
  window.location = { protocol: "https:", hostname: "stickers.example.test" };
  globalThis.document = { cookie: "", documentElement: { classList: { contains: () => false }, dataset: {} } };
  globalThis.CustomEvent = class extends Event { constructor(type, init = {}) { super(type, init); this.detail = init.detail; } };
  globalThis.localStorage = { getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
  clearStoredAuthTokens();
  setStoredAuthTokens({ accessToken: "synthetic-sticker-access", sessionId: "synthetic-sticker-session" }, BACKEND);
});
test.afterEach(() => {
  for (const key of ["fetch", "window", "document", "CustomEvent", "localStorage"]) delete globalThis[key];
});

test("account sticker requests never choose an owner or role and keep writes explicit", async () => {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, ...init });
    return new Response(JSON.stringify({ code: 200, data: init.method === "GET" ? [] : null, msg: "success" }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  };
  await userStickerApi.list(BACKEND);
  await userStickerApi.upload(new File(["synthetic image"], "sample.png", { type: "image/png" }), BACKEND);
  await userStickerApi.rename(42, "开心", BACKEND);
  await userStickerApi.remove(42, BACKEND);
  assert.deepEqual(requests.map(r => [new URL(r.url).pathname, r.method]), [
    ["/api/user/stickers", "GET"], ["/api/user/stickers", "POST"],
    ["/api/user/stickers/42", "PUT"], ["/api/user/stickers/42", "DELETE"],
  ]);
  assert.ok(requests[1].body instanceof FormData);
  assert.deepEqual([...requests[1].body.keys()], ["sticker"]);
  assert.deepEqual(JSON.parse(requests[2].body), { label: "开心" });
  assert.equal(requests[3].body, undefined);
});

test("user and legacy role sticker send identities remain distinct and never send asset URLs", async () => {
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ code: 200, data: { job_id: 1 }, msg: "success" }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  };
  await chatApi.sendSticker("", 10, 42, BACKEND, 5, sendScope("account-sticker"), "account");
  await chatApi.sendSticker("", 11, 42, BACKEND, 6, sendScope("role-sticker"));
  assert.deepEqual(bodies.map(body => body.client_operation_id), ["account-sticker", "role-sticker"]);
  assert.equal(bodies[0].user_sticker_id, 42);
  assert.equal(bodies[0].sticker_id, undefined);
  assert.equal(bodies[1].sticker_id, 42);
  assert.equal(bodies[1].user_sticker_id, undefined);
  assert.ok(bodies.every(body => !("asset_url" in body) && !("owner_user_id" in body)));
});

test("photo groups preserve caption and all media kinds send only the quote identity", async () => {
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ code: 200, data: { job_id: 1 }, msg: "success" }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const quote = { id: 12, role: "assistant", message: "客户端不能改写服务器原文", has_image: false };
  const photos = ["/api/assets/photo-one", "/api/assets/photo-two"];
  await chatApi.sendSticker("", 10, 0, BACKEND, 5, sendScope("photo"), "photo", photos, "一起看看", quote);
  await chatApi.sendSticker("", 10, 42, BACKEND, 5, sendScope("sticker"), "account", undefined, undefined, quote);
  await chatApi.sendMessage("", 10, "引用回复", BACKEND, 5, undefined, sendScope("text"), quote);
  assert.deepEqual(bodies[0].photo_urls, photos);
  assert.equal(bodies[0].user_input, "一起看看");
  assert.equal(bodies[0].sticker_id, undefined);
  assert.equal(bodies[1].user_sticker_id, 42);
  assert.ok(bodies.every(body => body.reply_to_id === 12 && !("reply_to" in body)));
  assert.ok(bodies.every(body => !JSON.stringify(body).includes(quote.message)));
});
