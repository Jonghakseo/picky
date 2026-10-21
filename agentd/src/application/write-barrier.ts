/**
 * Waits until the write chains behind `sources` are quiet, or `timeoutMs` passes.
 *
 * A write chain's tail resolves when the last write queued on it has settled, but finishing one
 * chain can queue work on another (a runtime event patches the session, which saves a file), so one
 * pass is not enough. Each pass waits for everything in flight, then looks again; the barrier ends
 * when a pass finds exactly the tails the previous pass already waited for. Rejections do not
 * matter here: a failed write is its caller's problem, the barrier only waits for it to be over.
 *
 * Returns false when time ran out with writes still in flight.
 */
export async function drainWriteChains(sources: ReadonlyArray<() => Promise<unknown>[]>, timeoutMs: number): Promise<boolean> {
  const snapshot = (): Set<Promise<unknown>> => new Set(sources.flatMap((source) => source()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
  const quiet = (async (): Promise<true> => {
    let seen = new Set<Promise<unknown>>();
    for (;;) {
      const current = snapshot();
      if (current.size === seen.size && [...current].every((tail) => seen.has(tail))) return true;
      seen = current;
      await Promise.allSettled([...current]);
    }
  })();
  try {
    return await Promise.race([quiet, expired]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
