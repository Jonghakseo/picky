import { randomUUID } from "node:crypto";

/**
 * The requests a daemon makes to the one client that holds a capability the daemon cannot serve itself: the Host's link holds
 * `pickleCreation` (create a Pickle in a child) and `pickleCompletion` (route a Pickle's completion). The daemon sends a request
 * event to the holder and the holder answers with a command that carries the request id.
 *
 * A request that finds no holder waits for one, up to its deadline: the holder is the Host's own link, which is not connected
 * while the Host starts, reconnects, or restarts around a daemon that stayed up. A holder that goes away with a request in flight
 * fails it (the answer can no longer come on that socket), or, for a request that is safe to send twice, sends it again to the next
 * holder before the deadline.
 */
export class HolderRequestBroker<Socket, Result> {
  private readonly pending = new Map<string, { resolve: (result: Result) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; holder: Socket }>();
  private readonly waiters = new Set<{ resolve: (holder: Socket) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly options: {
    /** The connected client that holds the capability, if any. */
    findHolder: () => Socket | undefined;
    idPrefix: string;
    /** How an error names the request: `Unknown <label> request: <id>`. */
    label: string;
    /** The failure for a holder that is missing at the deadline, or that left, or when the daemon stops. */
    unavailable: string;
    timeout: string;
  }) {}

  /** Sends a request to the holder (waiting for one) and resolves with its answer. `send` puts the request event on the holder's socket. */
  async request(deadline: number, send: (holder: Socket, requestId: string) => void, options: { resendWhenHolderLeaves?: boolean } = {}): Promise<Result> {
    for (;;) {
      const holder = await this.waitForHolder(deadline);
      try {
        return await this.sendTo(holder, deadline, send);
      } catch (error) {
        const holderLeft = error instanceof Error && error.message === this.options.unavailable;
        if (!options.resendWhenHolderLeaves || !holderLeft || Date.now() >= deadline) throw error;
      }
    }
  }

  /** A socket registered the capability: the requests waiting for a holder go to it. */
  holderRegistered(holder: Socket): void {
    for (const waiter of [...this.waiters]) {
      clearTimeout(waiter.timer);
      this.waiters.delete(waiter);
      waiter.resolve(holder);
    }
  }

  /** The holder answered. Only the socket that was asked can answer; anything else throws. */
  settle(holder: Socket, requestId: string, outcome: { result: Result } | { error: Error }): void {
    const pending = this.pending.get(requestId);
    if (!pending || pending.holder !== holder) throw new Error(`Unknown ${this.options.label} request: ${requestId}`);
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    if ("error" in outcome) pending.reject(outcome.error);
    else pending.resolve(outcome.result);
  }

  /** The holder's socket closed: what it was asked cannot be answered on it. */
  holderLeft(holder: Socket): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.holder !== holder) continue;
      clearTimeout(pending.timer);
      pending.reject(new Error(this.options.unavailable));
      this.pending.delete(requestId);
    }
  }

  stop(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(this.options.unavailable));
    }
    this.pending.clear();
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(this.options.unavailable));
    }
    this.waiters.clear();
  }

  private sendTo(holder: Socket, deadline: number, send: (holder: Socket, requestId: string) => void): Promise<Result> {
    const requestId = `${this.options.idPrefix}-${randomUUID()}`;
    return new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(this.options.timeout));
      }, Math.max(0, deadline - Date.now()));
      this.pending.set(requestId, { resolve, reject, timer, holder });
      send(holder, requestId);
    });
  }

  private waitForHolder(deadline: number): Promise<Socket> {
    const existing = this.options.findHolder();
    if (existing) return Promise.resolve(existing);
    return new Promise<Socket>((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new Error(this.options.unavailable));
        }, Math.max(0, deadline - Date.now())),
      };
      this.waiters.add(waiter);
    });
  }
}
