import type { Clock } from "../ports";

/** Time that passes only when a test says so. */
export class FakeClock implements Clock {
  private time = 0;
  private timers: { readonly due: number; readonly run: () => void }[] = [];

  now(): number {
    return this.time;
  }

  date(): Date {
    return new Date(Date.UTC(2026, 11, 1) + this.time * 1000);
  }

  after(seconds: number, run: () => void): () => void {
    const timer = { due: this.time + seconds, run };
    this.timers.push(timer);
    return () => { this.timers = this.timers.filter((other) => other !== timer); };
  }

  /** How long each open timer still waits. */
  get waits(): number[] {
    return this.timers.map(({ due }) => Math.round((due - this.time) * 1e6) / 1e6);
  }

  /** Runs what is due until then, each at its time, and lets promises follow. */
  async passTo(until: number): Promise<void> {
    await settle();
    for (;;) {
      const [next] = this.timers.filter(({ due }) => due <= until + 1e-9).sort((left, right) => left.due - right.due);
      if (!next) break;
      this.timers = this.timers.filter((timer) => timer !== next);
      this.time = Math.max(this.time, next.due);
      next.run();
      await settle();
    }
    this.time = Math.max(this.time, until);
  }

  pass(seconds: number): Promise<void> {
    return this.passTo(this.time + seconds);
  }
}

/** Everything that needs no time and no network has happened. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
}
