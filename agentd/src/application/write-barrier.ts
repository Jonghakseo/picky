/** Lets a barrier outlast its `timeoutMs` while writes still reach the disk; see `drainWriteChains`. */
export interface WriteBacklog {
  /** Counts finished writes. Only its changes matter. */
  finishedWrites: () => number;
  /** Without a finished write for this long, the backlog counts as stuck. */
  stallMs: number;
  /** The most time the backlog gets after `timeoutMs`, whatever its progress. */
  maxMs: number;
  /** Called when the extra wait starts: a deadline outside this process may end it before the barrier returns. */
  onStart?: () => void;
}

/**
 * Waits until the write chains behind `sources` are quiet, or `timeoutMs` passes.
 *
 * A write chain's tail resolves when the last write queued on it has settled, but finishing one
 * chain can queue work on another (a runtime event patches the session, which saves a file), so one
 * pass is not enough. Each pass waits for everything in flight, then looks again; the barrier ends
 * when a pass finds exactly the tails the previous pass already waited for. Rejections do not
 * matter here: a failed write is its caller's problem, the barrier only waits for it to be over.
 *
 * A slow disk is not a stuck write. With `backlog`, a barrier whose time is up keeps waiting for the
 * work queued by then, as long as writes keep finishing. Work queued later is not waited for, so a
 * daemon that keeps producing writes (a streaming turn) does not hold its own exit; the result then
 * says that writes were left.
 *
 * Returns false when it gave up with writes still in flight.
 */
export async function drainWriteChains(sources: ReadonlyArray<() => Promise<unknown>[]>, timeoutMs: number, backlog?: WriteBacklog): Promise<boolean> {
  const finishedAtStart = backlog?.finishedWrites();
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
    if (await Promise.race([quiet, expired])) return true;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!backlog || backlog.finishedWrites() === finishedAtStart) return false;
  backlog.onStart?.();
  const waited = snapshot();
  // A source may keep its settled tail, so only a tail that was not waited for means writes are left.
  return await drainBacklog([...waited], backlog) && [...snapshot()].every((tail) => waited.has(tail));
}

async function drainBacklog(tails: Promise<unknown>[], backlog: WriteBacklog): Promise<boolean> {
  // Monotonic: a wall clock that is set during the wait must not cut it short or stretch it.
  const deadline = performance.now() + backlog.maxMs;
  const drained = Promise.allSettled(tails).then(() => true);
  for (;;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return false;
    const finishedBefore = backlog.finishedWrites();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), Math.min(backlog.stallMs, remaining)); });
    try {
      if (await Promise.race([drained, waited])) return true;
    } finally {
      clearTimeout(timer);
    }
    if (backlog.finishedWrites() === finishedBefore) return false;
  }
}
