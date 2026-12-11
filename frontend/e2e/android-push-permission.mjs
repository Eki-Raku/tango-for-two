import assert from "node:assert/strict";

// Chromium runs the production settings control. The Android OS bridge and server use isolated fixtures.
export async function checkAndroidPermissionChanges(page) {
  const subscriptions = [];
  await page.route("**/api/push/installations/test-phone/subscriptions/android", route => {
    const request = route.request();
    subscriptions.push(request.method());
    return route.fulfill({ json: { code: 200, data: { binding: request.postDataJSON()?.binding } } });
  });
  await page.evaluate(() => {
    localStorage.setItem("t2-online-android-session", "fixture");
    window.permissionFixture = { allowed: true, running: true, settings: 0 };
    const os = window.permissionFixture;
    window.T2NativeBridge = {
      async takePendingDeepLink() { return null; },
      async onlinePushInstallation() { return "test-phone"; },
      async onlinePushConfigured() { return os.running; },
      async onlinePushNotificationsAllowed() { return os.allowed; },
      async openOnlinePushNotificationSettings() { os.settings++; },
      async startOnlinePush() { os.running = true; return true; },
      async stopOnlinePush() { os.running = false; },
    };
  });
  await page.evaluate(() => window.accessSettingsFixture.go("/settings?fixture=android-push"));
  const on = page.getByRole("button", { name: "关闭通知", exact: true });
  const off = page.getByRole("button", { name: "开启通知", exact: true });
  await on.waitFor();
  for (const permission of [false, null]) {
    await page.evaluate(value => {
      const os = window.permissionFixture;
      if (value === null) delete window.T2NativeBridge.onlinePushNotificationsAllowed;
      else os.allowed = value;
      window.dispatchEvent(new Event("t2-native-resume"));
    }, permission);
    await off.waitFor();
    await page.getByText("请在系统设置中允许 T² 发送通知。", { exact: true }).waitFor();
    const before = await page.evaluate(() => window.permissionFixture.settings);
    assert.equal(before, permission === false ? 0 : 1);
    await off.click();
    await page.waitForFunction(previous => window.permissionFixture.settings === previous + 1, before);

    await page.evaluate(() => {
      window.permissionFixture.allowed = true;
      window.T2NativeBridge.onlinePushNotificationsAllowed = async () => window.permissionFixture.allowed;
      window.dispatchEvent(new Event("t2-native-resume"));
    });
    await on.waitFor();
  }
  assert.deepEqual(subscriptions, ["PUT", "PUT"]);
  await on.click();
  await off.waitFor();
  assert.deepEqual(subscriptions, ["PUT", "PUT", "DELETE"]);
  await page.evaluate(() => window.dispatchEvent(new Event("t2-native-resume")));
  assert.equal(await page.evaluate(() => localStorage.getItem("t2-online-android-session")), null);
}
