import type { DaemonId } from "./session-directory.js";

/** One WebSocket to a daemon. The link reads `hello` itself; everything after it is the relay's. */
export interface UpstreamSocket {
  send(text: string): void;
  close(): void;
  /** Stops reading the daemon's frames (TCP flow control holds the rest at the daemon) until `resume`. Optional for fakes. */
  pause?(): void;
  resume?(): void;
}

export interface UpstreamSocketHandlers {
  onMessage(text: string): void;
  /** Called once when the socket is gone, whether it never opened, errored, or was closed. */
  onClose(): void;
}

export type UpstreamConnector = (target: { daemon: DaemonId; port: number }, handlers: UpstreamSocketHandlers) => UpstreamSocket;

export interface BackoffOptions {
  initialMs: number;
  maxMs: number;
}

export const DEFAULT_RECONNECT_BACKOFF: BackoffOptions = { initialMs: 100, maxMs: 2_000 };

export interface UpstreamLinkOptions {
  daemon: DaemonId;
  connector: UpstreamConnector;
  /** The daemon's port while the supervisor still holds it, otherwise undefined: no reconnect then. */
  resolvePort: () => number | undefined;
  backoff?: BackoffOptions;
  onReady: () => void;
  onMessage: (text: string) => void;
  /** The socket closed (also before `hello`). The link reconnects by itself while the daemon is alive. */
  onDown: () => void;
}

type LinkState = "connecting" | "ready" | "waiting" | "stopped";

/**
 * One client's connection to one daemon. Frames sent before the daemon's `hello` wait for it and
 * are dropped if the socket closes first: a reconnect re-registers from scratch, so a stale queue
 * would speak for a socket that no longer exists. A closed socket is replaced with 100 ms
 * doubling to 2 s backoff for as long as the supervisor still holds the daemon.
 */
export class UpstreamLink {
  readonly daemon: DaemonId;
  private state: LinkState = "waiting";
  private socket?: UpstreamSocket;
  private queue: string[] = [];
  private timer?: NodeJS.Timeout;
  private delayMs: number;
  private readonly backoff: BackoffOptions;
  /** How many registrations this link has sent, over all its sockets: ids `X`, `X~1`, `X~2`... */
  registrationCount = 0;
  /** The current socket has been sent a registration (possibly still queued). */
  registeredOnSocket = false;
  /** Reading is paused because the client this link serves has not caught up; a new socket starts paused too. */
  private paused = false;

  constructor(private readonly options: UpstreamLinkOptions) {
    this.daemon = options.daemon;
    this.backoff = options.backoff ?? DEFAULT_RECONNECT_BACKOFF;
    this.delayMs = this.backoff.initialMs;
  }

  /** `hello` was read on the current socket. */
  get ready(): boolean {
    return this.state === "ready";
  }

  /** A socket exists, opening or open. A link between attempts has none. */
  get hasSocket(): boolean {
    return this.state === "connecting" || this.state === "ready";
  }

  start(): void {
    if (this.state === "stopped" || this.socket) return;
    this.connect();
  }

  send(text: string): void {
    if (this.state === "ready") this.socket?.send(text);
    else if (this.state === "connecting") this.queue.push(text);
  }

  /** Pauses or resumes reading the daemon's frames, on this socket and on any later one. */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.socket?.pause?.();
    else this.socket?.resume?.();
  }

  stop(): void {
    if (this.state === "stopped") return;
    this.state = "stopped";
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.queue = [];
    const socket = this.socket;
    this.socket = undefined;
    this.registeredOnSocket = false;
    socket?.close();
  }

  private connect(): void {
    const port = this.options.resolvePort();
    if (port === undefined) {
      this.state = "waiting";
      return;
    }
    this.state = "connecting";
    this.registeredOnSocket = false;
    let sawHello = false;
    const socket: UpstreamSocket = this.options.connector({ daemon: this.daemon, port }, {
      onMessage: (text) => {
        if (this.socket !== socket) return;
        if (sawHello) {
          this.options.onMessage(text);
          return;
        }
        if (!isHello(text)) return;
        sawHello = true;
        this.becomeReady();
      },
      onClose: () => {
        if (this.socket !== socket) return;
        this.handleClose();
      },
    });
    this.socket = socket;
    if (this.paused) socket.pause?.();
  }

  private becomeReady(): void {
    this.state = "ready";
    this.delayMs = this.backoff.initialMs;
    const queued = this.queue;
    this.queue = [];
    for (const text of queued) this.socket?.send(text);
    this.options.onReady();
  }

  private handleClose(): void {
    this.socket = undefined;
    this.queue = [];
    this.registeredOnSocket = false;
    this.state = "waiting";
    this.options.onDown();
    if (this.state === "waiting" && this.options.resolvePort() !== undefined) this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.timer) return;
    const delay = this.delayMs;
    this.delayMs = Math.min(delay * 2, this.backoff.maxMs);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.state === "waiting") this.connect();
    }, delay);
    this.timer.unref?.();
  }
}

function isHello(text: string): boolean {
  try {
    return (JSON.parse(text) as { type?: unknown } | null)?.type === "hello";
  } catch {
    return false;
  }
}
