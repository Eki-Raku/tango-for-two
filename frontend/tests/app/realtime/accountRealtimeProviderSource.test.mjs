import assert from "node:assert/strict";
import test from "node:test";
import { readSourceFamily } from "../../helpers/readSourceFamily.mjs";

const providerPath = new URL("../../../app/realtime/AccountRealtimeProvider.tsx", import.meta.url);

test("account realtime is owned by the authenticated shell rather than Chat", () => {
  const source = readSourceFamily(providerPath, "utf8");
  const layout = readSourceFamily(new URL("../../../app/components/layout/MainLayout.tsx", import.meta.url), "utf8");
  const chat = readSourceFamily(new URL("../../../app/pages/Chat/Chat.tsx", import.meta.url), "utf8");

  assert.match(source, /connectAuthenticatedSse/);
  assert.match(source, /Boolean\(user\)/);
  assert.match(source, /if \(!config\.remoteReady \|\| !config\.backendPath \|\| !user\?\.user_id\) return/);
  assert.match(source, /if \(!active \|\| !chatRealtimeAllowed\) return/);
  assert.match(source, /appendHumanizedReplyPart/);
  assert.match(source, /markRealtimeUnread/);
  assert.match(source, /reconcileHistory/);
  assert.match(source, /useAccountNotificationPrivacy/);
  assert.doesNotMatch(source, /notificationPreviewLevelRef\.current = "generic_message"/);
  assert.match(source, /notificationPreviewLevelRef\.current === "off"/);
  assert.match(source, /fetchUnreadSummary/);
  assert.match(source, /await notifyHumanizedReply\(title, body, target, previousHistory !== undefined\)/);
  assert.match(source, /delivery === "denied"/);
  assert.match(source, /delivery !== "permission_required"/);
  assert.match(source, /NATIVE_NOTIFICATION_PERMISSION_EVENT/);
  assert.match(layout, /AccountRealtimeProvider/);
  assert.doesNotMatch(chat, /connectAuthenticatedSse\(/);
});

test("one HMR-safe store listener clears realtime scope on a real auth-session boundary", () => {
  const providerSource = readSourceFamily(providerPath, "utf8");
  const storeSource = readSourceFamily(new URL("../../../app/stores/chatStore.ts", import.meta.url), "utf8");
  const listenerSource = readSourceFamily(new URL("../../../app/stores/chat/sessionBoundaryListener.ts", import.meta.url), "utf8");

  assert.doesNotMatch(providerSource, /AUTH_SESSION_CHANGED_EVENT/);
  assert.match(storeSource, /installChatSessionBoundaryListener/);
  assert.match(listenerSource, /AUTH_SESSION_CHANGED_EVENT/);
  assert.match(listenerSource, /Symbol\.for\("game\.chat\.session-boundary-listener"\)/);
  assert.doesNotMatch(
    providerSource,
    /useEffect\(\(\) => \(\) => \{\s*useChatStore\.getState\(\)\.clearRealtimeScope\(\)/,
  );
});
