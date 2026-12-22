/**
 * A provider sign-in token can rotate at any time: a Pi model runtime refreshes an expiring OAuth token
 * and writes the new one to the credential file. For providers that rotate refresh tokens, a write cut off
 * by the process exiting leaves only a token the provider no longer accepts, and the user has to sign in
 * again. Whatever caches a runtime past one request settles its writes before the daemon exits.
 *
 * A runtime a service replaces is retired with Pi's `ModelRuntime.dispose()` (Pi 1.11), which also stops it from
 * starting another refresh. At exit the runtimes in use are only settled: the daemon is going away anyway.
 */
export interface CredentialWriteSettler {
  /** Resolves once the credential writes already started have finished. */
  settleCredentialWrites(): Promise<void>;
}

/**
 * Settles every runtime in `runtimes`, each a cached creation promise. A runtime still being created is
 * waited for, since creating one may refresh a token; one that failed to start has nothing to write. A
 * failing runtime does not keep the others from settling; the first failure is rethrown after all finish.
 */
export async function settleCachedRuntimes(runtimes: Iterable<Promise<CredentialWriteSettler> | undefined>): Promise<void> {
  const results = await Promise.allSettled([...runtimes].map(async (pending) => {
    if (!pending) return;
    const runtime = await pending.catch(() => undefined);
    await runtime?.settleCredentialWrites();
  }));
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failure) throw failure.reason;
}

export type CredentialSettleOutcome = "settled" | "timedOut" | "failed";

/**
 * The shutdown step: waits at most `timeoutMs` for every settler and never throws, so a stuck or failing
 * write cannot hold the exit. A write still running at the deadline is abandoned.
 */
export async function settleCredentialWritesBeforeExit(
  settlers: readonly CredentialWriteSettler[],
  timeoutMs: number,
  log: (message: string, fields: Record<string, string | number>) => void,
): Promise<CredentialSettleOutcome> {
  if (settlers.length === 0) return "settled";
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"timedOut">((resolve) => {
    timer = setTimeout(() => resolve("timedOut"), timeoutMs);
    timer.unref?.();
  });
  const settled = Promise.allSettled(settlers.map((settler) => settler.settleCredentialWrites())).then((results) => {
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    for (const failure of failures) {
      log("credential writes failed at shutdown", { error: failure.reason instanceof Error ? failure.reason.message : String(failure.reason) });
    }
    return failures.length > 0 ? "failed" as const : "settled" as const;
  });
  const outcome = await Promise.race([settled, deadline]);
  clearTimeout(timer);
  if (outcome === "timedOut") log("credential writes still pending at shutdown", { waitedMs: timeoutMs });
  return outcome;
}
