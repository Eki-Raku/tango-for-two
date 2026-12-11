import assert from "node:assert/strict";
import test from "node:test";

import {
  AuthSessionMutationLockUnavailableError,
  createAuthSessionMutationCoordinator,
} from "../../../app/lib/auth-session-mutation.ts";


class SerialWebLocks {
  #tails = new Map();

  names = [];

  request(name, _options, callback) {
    this.names.push(name);
    const previous = this.#tails.get(name) || Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(callback);
    const tail = current.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      if (this.#tails.get(name) === tail) this.#tails.delete(name);
    });
    this.#tails.set(name, tail);
    return current;
  }
}


class SerialIndexedDbFactory {
  #databases = new Map();

  open(name) {
    const request = {};
    queueMicrotask(() => {
      let database = this.#databases.get(name);
      const created = !database;
      if (!database) {
        database = new SerialIndexedDbDatabase();
        this.#databases.set(name, database);
      }
      request.result = database;
      if (created) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }
}


class SerialIndexedDbDatabase {
  #records = new Map();
  #tail = Promise.resolve();
  #hasStore = false;

  objectStoreNames = {
    contains: () => this.#hasStore,
  };

  createObjectStore() {
    this.#hasStore = true;
  }

  transaction() {
    const transaction = new SerialIndexedDbTransaction(this.#records);
    const turn = this.#tail
      .catch(() => undefined)
      .then(() => transaction.start());
    this.#tail = turn;
    return transaction;
  }
}


class SerialIndexedDbTransaction {
  #records;
  #request = null;
  #put = null;
  #aborted = false;

  error = null;
  oncomplete = null;
  onabort = null;
  onerror = null;

  constructor(records) {
    this.#records = records;
  }

  objectStore() {
    return {
      get: (key) => {
        const request = {};
        this.#request = { key, request };
        return request;
      },
      put: (value) => {
        this.#put = value;
        return {};
      },
    };
  }

  abort() {
    this.#aborted = true;
  }

  async start() {
    await Promise.resolve();
    if (!this.#request) throw new Error("test transaction did not issue a read");
    this.#request.request.result = this.#records.get(this.#request.key);
    try {
      this.#request.request.onsuccess?.();
    } catch (error) {
      this.error = error;
      this.#aborted = true;
    }
    await Promise.resolve();
    if (this.#aborted) {
      this.onabort?.();
      return;
    }
    if (this.#put) this.#records.set(this.#put.scope, this.#put);
    this.oncomplete?.();
  }
}


test("Web Locks releases a failed session mutation so the next writer does not deadlock", async () => {
  const locks = new SerialWebLocks();
  const coordinate = createAuthSessionMutationCoordinator({
    webLocks: locks,
    indexedDB: null,
    singleContext: false,
  });

  await assert.rejects(
    coordinate("https://api.game.test/tenant-a", () => {
      throw new Error("writer failed");
    }),
    /writer failed/,
  );
  const result = await coordinate("https://api.game.test/tenant-a", () => "committed");

  assert.equal(result, "committed");
  assert.equal(locks.names.length, 2);
  assert.equal(locks.names[0], locks.names[1]);
  assert.equal(locks.names[0], "t2-auth-session-write-v1");
});


test("Web Locks serializes different backend paths that share one origin storage slot", async () => {
  const locks = new SerialWebLocks();
  const coordinate = createAuthSessionMutationCoordinator({
    webLocks: locks,
    indexedDB: null,
    singleContext: false,
  });

  let sharedSession = "session-old";
  const observed = [];
  await Promise.all([
    coordinate("https://api.game.test/tenant-a/", () => {
      observed.push(sharedSession);
      sharedSession = "session-a";
    }),
    coordinate("https://api.game.test/tenant-b", () => {
      observed.push(sharedSession);
      sharedSession = "session-b";
    }),
  ]);

  assert.equal(new Set(locks.names).size, 1);
  assert.deepEqual(observed, ["session-old", "session-a"]);
  assert.equal(sharedSession, "session-b");
});


test("IndexedDB fallback serializes different backend paths that share one origin storage slot", async () => {
  const coordinate = createAuthSessionMutationCoordinator({
    webLocks: null,
    indexedDB: new SerialIndexedDbFactory(),
    singleContext: false,
  });
  let sharedSession = "session-old";
  const observed = [];

  await Promise.all([
    coordinate("https://api.game.test/tenant-a", () => {
      observed.push(sharedSession);
      sharedSession = "session-a";
    }),
    coordinate("https://api.game.test/tenant-b", () => {
      observed.push(sharedSession);
      sharedSession = "session-b";
    }),
  ]);

  assert.deepEqual(observed, ["session-old", "session-a"]);
  assert.equal(sharedSession, "session-b");
});


test("browser writers fail closed when neither Web Locks nor IndexedDB is available", async () => {
  const coordinate = createAuthSessionMutationCoordinator({
    webLocks: null,
    indexedDB: null,
    singleContext: false,
  });
  let wrote = false;

  await assert.rejects(
    coordinate("https://api.game.test", () => {
      wrote = true;
    }),
    AuthSessionMutationLockUnavailableError,
  );
  assert.equal(wrote, false);
});


test("session mutation callbacks must complete synchronously", async () => {
  const locks = new SerialWebLocks();
  const coordinate = createAuthSessionMutationCoordinator({
    webLocks: locks,
    indexedDB: null,
    singleContext: false,
  });

  await assert.rejects(
    coordinate("https://api.game.test", async () => "unsafe-late-write"),
    /must be synchronous/,
  );
});
