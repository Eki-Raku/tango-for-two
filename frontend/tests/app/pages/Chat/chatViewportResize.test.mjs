import assert from "node:assert/strict";
import test from "node:test";
import { followChatViewportResize } from "../../../../app/pages/Chat/initialChatLayout.ts";

function fixture(t, top = 600) {
  const previous = globalThis.ResizeObserver;
  let resize;
  let disconnected = false;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect() { disconnected = true; }
  };
  const container = Object.assign(new EventTarget(), {
    clientHeight: 400, scrollHeight: 1000, scrollTop: top,
    scrollTo({ top }) {
      this.scrollTop = Math.max(0, top - this.clientHeight);
      this.dispatchEvent(new Event("scroll"));
    },
  });
  const stop = followChatViewportResize(container);
  t.after(() => { stop(); globalThis.ResizeObserver = previous; });
  return { container, resize: () => resize(), stop, disconnected: () => disconnected };
}

test("typing multiple lines keeps a pinned conversation visible even when scroll precedes resize", t => {
  const { container, resize } = fixture(t);
  container.clientHeight = 304;
  container.dispatchEvent(new Event("scroll"));
  resize();
  assert.equal(container.scrollTop, 696);
  container.clientHeight = 400;
  resize();
  assert.equal(container.scrollTop, 600);
});

test("keyboard changes preserve historical reading; returning to bottom resumes following", t => {
  const { container, resize } = fixture(t);
  container.scrollTop = 200;
  container.dispatchEvent(new Event("scroll"));
  container.clientHeight = 200;
  resize();
  assert.equal(container.scrollTop, 200);
  container.clientHeight = 350;
  resize();
  assert.equal(container.scrollTop, 200);
  container.scrollTop = 650;
  container.dispatchEvent(new Event("scroll"));
  container.clientHeight = 250;
  resize();
  assert.equal(container.scrollTop, 750);
});

test("message-only changes do not take over scrolling and teardown disconnects the observer", t => {
  const { container, resize, stop, disconnected } = fixture(t, 200);
  container.scrollHeight += 500;
  resize();
  assert.equal(container.scrollTop, 200);
  stop();
  assert.equal(disconnected(), true);
});
