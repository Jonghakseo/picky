import type { WebSocket } from "ws";
import { HolderRequestBroker } from "../../application/holder-request-broker.js";

export const APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE = "Picky app push-to-talk control unavailable";
const APP_PUSH_TO_TALK_CONTROL_TIMEOUT = "Picky app push-to-talk control timed out";
const PUSH_TO_TALK_CONTROL_TIMEOUT_MS = 2_000;

export const APP_CONTROL_UNAVAILABLE = "Picky app is not connected, so there is no window to open";
export const APP_CONTROL_TIMEOUT = "Picky app did not answer in time";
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
  timeoutMs: number;
}

/**
 * The requests the daemon sends to the desktop app that holds one capability, each answered by a command that carries the
 * request id. A request fails at once when no app is connected: unlike the Host's own link, which reconnects by itself, a
 * missing app means nobody is at a screen. Only the app that was asked can answer, and its requests fail when it leaves.
 */
export class AppRequests {
  private readonly broker: HolderRequestBroker<WebSocket, void>;

  constructor(private readonly options: AppRequestsOptions) {
    this.broker = new HolderRequestBroker<WebSocket, void>({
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

  /** `send` puts the request event on the app's socket. Rejects with the `unavailable` or `timeout` message, or the app's own failure. */
  async request(send: (app: WebSocket, requestId: string) => void): Promise<void> {
    if (!this.hasApp) throw new Error(this.options.unavailable);
    await this.broker.request(Date.now() + this.options.timeoutMs, send);
  }

  complete(app: WebSocket, requestId: string, failure?: Error): void {
    this.broker.settle(app, requestId, failure ? { error: failure } : { result: undefined });
  }

  appLeft(app: WebSocket): void {
    this.broker.holderLeft(app);
  }

  stop(): void {
    this.broker.stop();
  }
}

/** The two request lines of this slice: `picky ptt` and `picky open | stop | main-new`. */
export function createAppControlRequests(findApp: (capability: "pushToTalkControl" | "appControl") => WebSocket | undefined): { pushToTalk: AppRequests; appControl: AppRequests } {
  return {
    pushToTalk: new AppRequests({
      findApp: () => findApp("pushToTalkControl"),
      idPrefix: "ptt-control",
      label: "push-to-talk control",
      unavailable: APP_PUSH_TO_TALK_CONTROL_UNAVAILABLE,
      timeout: APP_PUSH_TO_TALK_CONTROL_TIMEOUT,
      timeoutMs: PUSH_TO_TALK_CONTROL_TIMEOUT_MS,
    }),
    appControl: new AppRequests({
      findApp: () => findApp("appControl"),
      idPrefix: "app-control",
      label: "app control",
      unavailable: APP_CONTROL_UNAVAILABLE,
      timeout: APP_CONTROL_TIMEOUT,
      timeoutMs: APP_CONTROL_TIMEOUT_MS,
    }),
  };
}
