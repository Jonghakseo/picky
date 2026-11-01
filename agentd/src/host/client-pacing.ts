/**
 * A client that reads slower than its daemons write (the bootstrap of every session's snapshot, 100 MB or more on a long-used
 * Mac) is paced: above the high mark its upstreams stop being read, below the low mark they are read again. The daemons keep
 * the rest behind TCP flow control, so the client gets every frame in order and its connection stays up.
 */
export const CLIENT_BUFFERED_HIGH_WATER_BYTES = 8 * 1024 * 1024;
export const CLIENT_BUFFERED_LOW_WATER_BYTES = 1024 * 1024;
const DRAIN_POLL_MS = 20;

export class ClientPacing {
  /** Set while the upstreams are paused; it checks whether the client has drained. */
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly bufferedAmount: () => number,
    private readonly setUpstreamsPaused: (paused: boolean) => void,
  ) {}

  get paused(): boolean {
    return this.timer !== undefined;
  }

  /** Called after each frame sent to the client. */
  noteSent(): void {
    if (this.timer || this.bufferedAmount() <= CLIENT_BUFFERED_HIGH_WATER_BYTES) return;
    this.setUpstreamsPaused(true);
    this.timer = setInterval(() => {
      if (this.bufferedAmount() > CLIENT_BUFFERED_LOW_WATER_BYTES) return;
      this.stop();
      this.setUpstreamsPaused(false);
    }, DRAIN_POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
