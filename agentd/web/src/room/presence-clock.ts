/**
 * The room's wall clock for the presence line. While a retry counts down, each tick lands on the moment the shown
 * seconds change (`retryAt` minus a whole number of seconds) and the last one on `retryAt` itself, when the line goes
 * back to "retrying". Otherwise it ticks once a second.
 */
export function startPresenceClock(onTick: (now: number) => void, retryAt?: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (): void => {
    timer = setTimeout(() => {
      onTick(Date.now());
      schedule();
    }, nextPresenceTickDelay(Date.now(), retryAt));
  };
  schedule();
  return () => clearTimeout(timer);
}

/** Milliseconds until the countdown's whole seconds change (they are rounded up), or a second when nothing counts down. */
function nextPresenceTickDelay(now: number, retryAt: number | undefined): number {
  const remaining = retryAt === undefined ? Number.NaN : retryAt - now;
  if (!(remaining > 0) || !Number.isFinite(remaining)) return 1000;
  return remaining % 1000 || 1000;
}
