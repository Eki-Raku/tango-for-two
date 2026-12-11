import { normalizeBackendScope } from "~/lib/runtime-config-core";


const AUTH_SESSION_MUTATION_LOCK_PREFIX = "t2-auth-session-write-v1";
const AUTH_SESSION_MUTATION_DB_PREFIX = "t2-auth-session-write-v1";
const AUTH_SESSION_MUTATION_STORE = "mutation_fences";
// Tokens and trusted credentials each occupy one origin-wide localStorage key,
// so every backend path must serialize through this same physical slot.
const AUTH_SESSION_MUTATION_STORAGE_SCOPE = "origin-auth-session-slot";

type SyncMutation<T> = () => T;

type WebLockManagerLike = {
  request<T>(
    name: string,
    options: { mode: "exclusive" },
    callback: () => T | Promise<T>,
  ): Promise<T>;
};

type AuthSessionMutationEnvironment = {
  webLocks: WebLockManagerLike | null;
  indexedDB: IDBFactory | null;
  singleContext: boolean;
};

type AuthSessionMutationFence = {
  scope: string;
  fence: number;
  committedAt: number;
};

export class AuthSessionMutationLockUnavailableError extends Error {
  constructor(message = "authenticated session storage is temporarily unavailable") {
    super(message);
    this.name = "AuthSessionMutationLockUnavailableError";
  }
}

export type AuthSessionMutationCoordinator = <T>(
  backendPath: string,
  mutation: SyncMutation<T>,
) => Promise<T>;

const databasePromises = new WeakMap<IDBFactory, Map<string, Promise<IDBDatabase>>>();
const singleContextTails = new Map<string, Promise<void>>();

export function createAuthSessionMutationCoordinator(
  environment: AuthSessionMutationEnvironment,
): AuthSessionMutationCoordinator {
  return async <T>(backendPath: string, mutation: SyncMutation<T>): Promise<T> => {
    requireBackendScope(backendPath);
    if (environment.webLocks) {
      let callbackStarted = false;
      try {
        return await environment.webLocks.request(
          mutationLockName(),
          { mode: "exclusive" },
          () => {
            callbackStarted = true;
            return invokeSynchronousMutation(mutation);
          },
        );
      } catch (error) {
        // A mutation error belongs to the caller and must not be replayed under
        // another coordinator. Only a lock-manager failure before entry may
        // use the IndexedDB fallback.
        if (callbackStarted) throw error;
      }
    }
    if (environment.indexedDB) {
      return runInIndexedDbTransaction(
        environment.indexedDB,
        AUTH_SESSION_MUTATION_STORAGE_SCOPE,
        mutation,
      );
    }
    if (environment.singleContext) {
      return runInSingleContextQueue(AUTH_SESSION_MUTATION_STORAGE_SCOPE, mutation);
    }
    throw new AuthSessionMutationLockUnavailableError();
  };
}

export function withAuthSessionMutationLock<T>(
  backendPath: string,
  mutation: SyncMutation<T>,
): Promise<T> {
  return createAuthSessionMutationCoordinator(resolveDefaultEnvironment())(
    backendPath,
    mutation,
  );
}

function resolveDefaultEnvironment(): AuthSessionMutationEnvironment {
  const locks = typeof navigator === "undefined"
    ? null
    : (navigator as Navigator & { locks?: WebLockManagerLike }).locks || null;
  const indexedDbFactory = typeof indexedDB === "undefined" ? null : indexedDB;
  const isNodeRuntime = typeof process !== "undefined" && Boolean(process.versions?.node);
  return {
    webLocks: locks && typeof locks.request === "function" ? locks : null,
    indexedDB: indexedDbFactory,
    singleContext: typeof window === "undefined" || isNodeRuntime,
  };
}

function requireBackendScope(backendPath: string): string {
  const backendScope = normalizeBackendScope(backendPath);
  if (!backendScope) {
    throw new AuthSessionMutationLockUnavailableError(
      "authenticated session mutation requires a resolved backend scope",
    );
  }
  return backendScope;
}

function mutationLockName(): string {
  return AUTH_SESSION_MUTATION_LOCK_PREFIX;
}

function invokeSynchronousMutation<T>(mutation: SyncMutation<T>): T {
  const result = mutation();
  if (
    result !== null
    && (typeof result === "object" || typeof result === "function")
    && typeof (result as { then?: unknown }).then === "function"
  ) {
    throw new TypeError("auth session mutation callbacks must be synchronous");
  }
  return result;
}

async function runInSingleContextQueue<T>(
  backendScope: string,
  mutation: SyncMutation<T>,
): Promise<T> {
  const previous = singleContextTails.get(backendScope) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => gate);
  singleContextTails.set(backendScope, tail);
  await previous.catch(() => undefined);
  try {
    return invokeSynchronousMutation(mutation);
  } finally {
    release();
    if (singleContextTails.get(backendScope) === tail) {
      singleContextTails.delete(backendScope);
    }
  }
}

async function runInIndexedDbTransaction<T>(
  indexedDbFactory: IDBFactory,
  backendScope: string,
  mutation: SyncMutation<T>,
): Promise<T> {
  let database: IDBDatabase;
  try {
    database = await openMutationDatabase(indexedDbFactory);
  } catch (error) {
    throw unavailableFrom(error);
  }

  return new Promise<T>((resolve, reject) => {
    let transaction: IDBTransaction;
    try {
      transaction = database.transaction(AUTH_SESSION_MUTATION_STORE, "readwrite");
    } catch (error) {
      reject(unavailableFrom(error));
      return;
    }

    let result: T;
    let mutationCompleted = false;
    let mutationError: unknown;
    let settled = false;
    const settleRejected = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    transaction.oncomplete = () => {
      if (settled) return;
      if (!mutationCompleted) {
        settleRejected(unavailableFrom(transaction.error));
        return;
      }
      settled = true;
      resolve(result);
    };
    transaction.onabort = () => {
      settleRejected(mutationError || unavailableFrom(transaction.error));
    };
    transaction.onerror = () => {
      if (!mutationError) mutationError = unavailableFrom(transaction.error);
    };

    const store = transaction.objectStore(AUTH_SESSION_MUTATION_STORE);
    const request = store.get(backendScope) as IDBRequest<AuthSessionMutationFence | undefined>;
    request.onerror = () => {
      mutationError = unavailableFrom(request.error);
      try {
        transaction.abort();
      } catch {
        settleRejected(mutationError);
      }
    };
    request.onsuccess = () => {
      const previousFence = Number(request.result?.fence || 0);
      try {
        result = invokeSynchronousMutation(mutation);
        store.put({
          scope: backendScope,
          fence: Number.isSafeInteger(previousFence) ? previousFence + 1 : 1,
          committedAt: Date.now(),
        } satisfies AuthSessionMutationFence);
        mutationCompleted = true;
      } catch (error) {
        mutationError = error;
        try {
          transaction.abort();
        } catch {
          settleRejected(error);
        }
      }
    };
  });
}

function openMutationDatabase(
  indexedDbFactory: IDBFactory,
): Promise<IDBDatabase> {
  let factoryDatabases = databasePromises.get(indexedDbFactory);
  if (!factoryDatabases) {
    factoryDatabases = new Map();
    databasePromises.set(indexedDbFactory, factoryDatabases);
  }
  const databaseName = AUTH_SESSION_MUTATION_DB_PREFIX;
  const existing = factoryDatabases.get(databaseName);
  if (existing) return existing;

  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDbFactory.open(databaseName, 1);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(AUTH_SESSION_MUTATION_STORE)) {
        request.result.createObjectStore(AUTH_SESSION_MUTATION_STORE, { keyPath: "scope" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("auth session mutation database upgrade was blocked"));
  }).catch((error) => {
    factoryDatabases?.delete(databaseName);
    throw error;
  });
  factoryDatabases.set(databaseName, opening);
  return opening;
}

function unavailableFrom(error: unknown): AuthSessionMutationLockUnavailableError {
  const reason = error instanceof Error && error.message ? `: ${error.message}` : "";
  return new AuthSessionMutationLockUnavailableError(
    `authenticated session storage coordination failed${reason}`,
  );
}
