import assert from "node:assert/strict";
import test from "node:test";

import { installChatSessionBoundaryListener } from "../../../app/stores/chat/sessionBoundaryListener.ts";

class CountingEventTarget extends EventTarget {
  sessionListenerAdds = 0;

  addEventListener(type, listener, options) {
    if (type === "t2-auth-session-changed") this.sessionListenerAdds += 1;
    return super.addEventListener(type, listener, options);
  }
}

test("reinstalling the chat session boundary updates the HMR callback without adding a duplicate listener", () => {
  const target = new CountingEventTarget();
  let staleClears = 0;
  let currentClears = 0;

  installChatSessionBoundaryListener(target, () => { staleClears += 1; });
  installChatSessionBoundaryListener(target, () => { currentClears += 1; });
  target.dispatchEvent(new Event("t2-auth-session-changed"));

  assert.equal(target.sessionListenerAdds, 1);
  assert.equal(staleClears, 0);
  assert.equal(currentClears, 1);
});
