import assert from "node:assert/strict";
import test from "node:test";

import { performProfileLogout } from "../../../../app/pages/Profile/profileLogout.ts";


test("profile keeps the page open and exposes logout all failures", async () => {
  const navigations = [];
  const notices = [];

  const completed = await performProfileLogout({
    scope: "all",
    logout: async () => {
      throw new Error("退出所有设备失败");
    },
    navigate: (...args) => navigations.push(args),
    setNotice: (message) => notices.push(message),
  });

  assert.equal(completed, false);
  assert.deepEqual(navigations, []);
  assert.deepEqual(notices, ["退出所有设备失败"]);
});


test("profile navigates to login only after logout all succeeds", async () => {
  const navigations = [];
  const notices = [];

  const completed = await performProfileLogout({
    scope: "all",
    logout: async () => {},
    navigate: (...args) => navigations.push(args),
    setNotice: (message) => notices.push(message),
  });

  assert.equal(completed, true);
  assert.deepEqual(navigations, [["/login", { replace: true }]]);
  assert.deepEqual(notices, []);
});
