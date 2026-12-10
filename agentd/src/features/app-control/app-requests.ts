import type { WebSocket } from "ws";
import { HolderRequestBroker } from "../../application/holder-request-broker.js";
import type { MessengerControlSnapshot } from "./schema.js";

export const APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE = "Picky app push-to-talk control unavailable";
const APP_PUSH_TO_TALK_CONTROL_TIMEOUT = "Picky app push-to-talk control timed out";
const PUSH_TO_TALK_CONTROL_TIMEOUT_MS = 2_000;

export const APP_CONTROL_UNAVAILABLE = "Picky app is not connected, so there is no window to open";
export const APP_CONTROL_TIMEOUT = "Picky app did not answer in time";
export const APP_CONTROL_STOPPING = "Picky is stopping";
/** The messenger actions run in the app, which keeps the token and runs the gateway; the daemon cannot stand in. */
export const APP_CONTROL_MESSENGER_UNAVAILABLE = "Picky app is not connected";
/** A new main conversation waits for the daemon to start the next session before the app answers. */
const APP_CONTROL_TIMEOUT_MS = 20_000;

/** Carries an error code to the CLI unchanged: the app's own, or one of this slice's. */
export class AppControlError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AppControlError";
  }
}

interface AppRequestsOptions {
  /** The connected desktop app that registered the capability, if any. */
  findApp: () => WebSocket | undefined;
  idPrefix: string;
  /** How an error names the request: `Unknown <label> request: <id>`. */
  label: string;
  unavailable: string;
  timeout: string;
  /** How long the app has to answer, unless a request says otherwise. */
  timeoutMs: number;
  /**
   * The failure of a request pending or made after `stop()`, when it must not read as "no app" (which the caller would answer
   * by doing the work itself). Without it, those requests fail with `unavailable`.
   */
  stopping?: () => Error;
}

/**
 * The requests the daemon sends to the desktop app that holds one capability, each answered by a command that carries the
 * request id. A request fails at once when no app is connected: unlike the Host's own link, which reconnects by itself, a
 * missing app means nobody is at a screen. Only the app that was asked can answer, and its requests fail when it leaves.
 */
export class AppRequests<Result = void> {
  private readonly broker: HolderRequestBroker<WebSocket, Result | undefined>;
  private stopped = false;

  constructor(private readonly options: AppRequestsOptions) {
    this.broker = new HolderRequestBroker<WebSocket, Result | undefined>({
      findHolder: options.findApp,
      idPrefix: options.idPrefix,
      label: options.label,
      unavailable: options.unavailable,
      timeout: options.timeout,
    });
  }

  get hasApp(): boolean {
    return this.options.findApp() !== undefined;
  }

  /**
   * `send` puts the request event on the app's socket. Resolves with what the app answered, and rejects with the `unavailable` or
   * `timeout` message, or the app's own failure. `timeoutMs` replaces the default for a request that waits on the user.
   */
  async request(send: (app: WebSocket, requestId: string) => void, options: { timeoutMs?: number } = {}): Promise<Result | undefined> {
    const stopping = this.options.stopping;
    if (this.stopped && stopping) throw stopping();
    if (!this.hasApp) throw new Error(this.options.unavailable);
    try {
      return await this.broker.request(Date.now() + (options.timeoutMs ?? this.options.timeoutMs), send);
    } catch (error) {
      if (this.stopped && stopping) throw stopping();
      throw error;
    }
  }

  complete(app: WebSocket, requestId: string, failure?: Error, result?: Result): void {
    this.broker.settle(app, requestId, failure ? { error: failure } : { result });
  }

  appLeft(app: WebSocket): void {
    this.broker.holderLeft(app);
  }

  stop(): void {
    this.stopped = true;
    this.broker.stop();
  }
}

/**
 * The two request lines of this slice: `picky ptt` and `picky open | stop | main-new | telegram-*`. An app-control answer carries
 * the messenger snapshot for a messenger action, and nothing for the others.
 */
export function createAppControlRequests(findApp: (capability: "pushToTalkControl" | "appControl") => WebSocket | undefined): { pushToTalk: AppRequests; appControl: AppRequests<MessengerControlSnapshot> } {
  return {
    pushToTalk: new AppRequests({
      findApp: () => findApp("pushToTalkControl"),
      idPrefix: "ptt-control",
      label: "push-to-talk control",
      unavailable: APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE,
      timeout: APP_PUSH_TO_TALK_CONTROL_TIMEOUT,
      timeoutMs: PUSH_TO_TALK_CONTROL_TIMEOUT_MS,
    }),
    appControl: new AppRequests<MessengerControlSnapshot>({
      findApp: () => findApp("appControl"),
      idPrefix: "app-control",
      label: "app control",
      unavailable: APP_CONTROL_UNAVAILABLE,
      timeout: APP_CONTROL_TIMEOUT,
      timeoutMs: APP_CONTROL_TIMEOUT_MS,
      // Not "no app": `picky stop` and `main-new` would fall back to the daemon's own stop or reset while it shuts down.
      stopping: () => new AppControlError("APP_CONTROL_STOPPING", APP_CONTROL_STOPPING),
    }),
  };
}
