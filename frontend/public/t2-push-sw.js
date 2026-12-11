/* T² 离线消息推送：只展示服务端已按隐私档位处理过的文案，点击回到对应角色的聊天。 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  const roleId = Number(payload.role_id) > 0 ? Number(payload.role_id) : 0;
  const onlineRoleId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(payload.online_role_id || "")
    ? payload.online_role_id : "";
  const cursor = Number(payload.message_cursor);
  event.waitUntil((async () => {
    const binding = await caches.match("/t2-push-binding", { cacheName: "t2-push-binding" });
    if (!binding || !payload.session_id || await binding.text() !== payload.session_id) return;
    if (onlineRoleId && (!Number.isSafeInteger(cursor) || cursor <= 0
      || !Number.isSafeInteger(payload.expires_at) || payload.expires_at * 1000 <= Date.now())) return;
    await self.registration.showNotification(String(payload.title || "Tango for Two"), {
      body: String(payload.body || "你有一条新消息"),
      icon: "/brand/app-192.png",
      badge: "/brand/app-192.png",
      // 同一角色只保留最新一条，避免离线期间堆满通知栏。
      tag: onlineRoleId ? `t2-online-role-${onlineRoleId}` : roleId ? `t2-role-${roleId}` : "t2-message",
      renotify: !onlineRoleId,
      data: { roleId, onlineRoleId, cursor, sessionId: payload.session_id },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const roleId = Number(event.notification.data && event.notification.data.roleId) || 0;
  const onlineRoleId = event.notification.data?.onlineRoleId;
  const cursor = event.notification.data?.cursor;
  const path = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(onlineRoleId || "")
    ? `/chat/online/${onlineRoleId.toLowerCase()}${Number.isSafeInteger(cursor) && cursor > 0 ? `?message=${cursor}` : ""}`
    : roleId ? `/chat?push_role=${roleId}` : "/chat";
  const target = new URL(path, self.location.origin).href;
  event.waitUntil((async () => {
    const binding = await caches.match("/t2-push-binding", { cacheName: "t2-push-binding" });
    if (!binding || await binding.text() !== event.notification.data?.sessionId) return;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      await existing.focus();
      return existing.navigate(target);
    }
    return self.clients.openWindow(target);
  })());
});
