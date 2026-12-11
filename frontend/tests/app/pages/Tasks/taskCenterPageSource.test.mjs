import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";


const routesSource = readFileSync(new URL("../../../../app/routes.ts", import.meta.url), "utf8");
const profileSource = readFileSync(new URL("../../../../app/pages/Profile/Profile.tsx", import.meta.url), "utf8");
const pageUrl = new URL("../../../../app/pages/Tasks/Tasks.tsx", import.meta.url);


test("task center is discoverable in navigation without a duplicate profile entry", () => {
  assert.match(routesSource, /route\("tasks",\s*"pages\/Tasks\/Tasks\.tsx"\)/);
  const navigation = readFileSync(new URL("../../../../app/components/navigation/CompanionNavigation.tsx", import.meta.url), "utf8");
  assert.match(navigation, /path: "\/tasks", label: "任务"/);
  assert.doesNotMatch(profileSource, /任务与恢复|to="\/tasks"/);
});


test("task page owns session fencing, abort cleanup, bounded polling, and both recovery actions", () => {
  assert.equal(existsSync(pageUrl), true);
  const source = readFileSync(pageUrl, "utf8");

  assert.match(source, /createAccountSessionKey/);
  assert.match(source, /selectCurrentAuthSessionId/);
  assert.match(source, /AbortController/);
  assert.match(source, /taskRefreshDelay/);
  assert.match(source, /taskCenterApi\.fetchReport/);
  assert.match(source, /taskCenterApi\.cancelWorkshop/);
  assert.match(source, /taskCenterApi\.retryAvatar/);
  assert.match(source, /task\.task_type === "relationship"/);
  assert.match(source, /task\.task_type === "chat_reply"/);
  assert.match(source, /MessageCircleWarning/);
  assert.match(source, /className="tasks-workspace"/);
  assert.match(source, /className="tasks-meta-actions"/);
  assert.match(source, /task\.task_type === "avatar" && task\.status === "failed" && task\.error_code/);
  assert.match(source, /avatarTaskErrorMessage\(\{ error_code: task\.error_code \}\)/);
  assert.match(source, /task\.error_message && <p>\{task\.error_message\}<\/p>/);
  assert.doesNotMatch(source, /queue_scope|trace_id|request_json|result_json/);
  assert.doesNotMatch(source, /<button[\s>]/);
});
