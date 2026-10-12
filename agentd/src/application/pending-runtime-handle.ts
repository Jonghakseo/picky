import type { RuntimeSessionHandle } from "../runtime/types.js";

export function awaitPendingRuntimeHandle(
  pending: Promise<RuntimeSessionHandle>,
  signal?: AbortSignal,
): Promise<RuntimeSessionHandle> {
  if (!signal) return pending;
  if (signal.aborted) return Promise.reject(abortSignalReason(signal));
  return new Promise<RuntimeSessionHandle>((resolve, reject) => {
    const onAbort = () => reject(abortSignalReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export function createPendingRuntimeHandle(): {
  promise: Promise<RuntimeSessionHandle>;
  resolve: (handle: RuntimeSessionHandle) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (handle: RuntimeSessionHandle) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<RuntimeSessionHandle>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  // Startup failures are handled by the session creation path; avoid an unhandled rejection
  // when no slash-command request races the pending handle.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/**
 * Registers a starting runtime so same-session requests can await it (and a cancel can abort the
 * wait). `release` clears startup bookkeeping, preserving a newer pending promise if present.
 */
export function registerPendingRuntimeHandle(
  handles: Map<string, Promise<RuntimeSessionHandle>>,
  abortControllers: Map<string, AbortController>,
  sessionId: string,
): ReturnType<typeof createPendingRuntimeHandle> & { release: () => void } {
  const pending = createPendingRuntimeHandle();
  handles.set(sessionId, pending.promise);
  abortControllers.set(sessionId, new AbortController());
  return {
    ...pending,
    release: () => {
      if (handles.get(sessionId) === pending.promise) handles.delete(sessionId);
      abortControllers.delete(sessionId);
    },
  };
}

function abortSignalReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error("Pending runtime handle wait aborted");
}
