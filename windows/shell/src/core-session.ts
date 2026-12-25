/** client-core as the rest of the shell uses it: ready or not, with links for windows. It outlives any one process of it. */
import type { ToShell } from "../../../web/client-core/src/shell/stdio";
import { CoreProcess, type CoreProcessOptions, type ToCore } from "./core-process";
import type { PageAddress } from "./page-windows";

type Ready = Extract<ToShell, { type: "ready" }>;

export interface CoreSessionOptions extends Omit<CoreProcessOptions, "onMessage" | "onLost"> {
  /** At its start and after each restart. */
  onReady(address: PageAddress): void;
  onLost(): void;
  onCall(call: Extract<ToShell, { type: "call" }>): void;
  /** Something the user asked for cannot be done. */
  onBeep(): void;
  onUnacknowledged(notice: Extract<ToShell, { type: "unacknowledged" }>["notice"]): void;
}

export class CoreSession {
  private readonly process: CoreProcess;
  private origin?: string;
  private nextLink = 0;
  private readonly links = new Map<string, (address: PageAddress) => void>();

  constructor(private readonly options: CoreSessionOptions) {
    this.process = new CoreProcess({
      ...options,
      onMessage: (message) => this.receive(message),
      onLost: () => {
        this.origin = undefined;
        options.onLost();
      },
    });
  }

  start(): void {
    this.process.start();
  }

  stop(): Promise<void> {
    return this.process.stop();
  }

  get pid(): number | undefined {
    return this.process.pid;
  }

  send(message: ToCore): void {
    this.process.send(message);
  }

  /** Waits through a restart: the window that asks is opened with whatever client-core runs then. */
  issueLink(): Promise<PageAddress> {
    const id = `w${(this.nextLink += 1)}`;
    return new Promise((resolve) => {
      this.links.set(id, resolve);
      if (this.origin !== undefined) this.send({ type: "issueLink", id });
    });
  }

  private receive(message: ToShell): void {
    switch (message.type) {
      case "ready": return this.ready(message);
      case "call": return this.options.onCall(message);
      case "beep": return this.options.onBeep();
      case "unacknowledged": return this.options.onUnacknowledged(message.notice);
      case "link": {
        const resolve = this.links.get(String(message.id));
        this.links.delete(String(message.id));
        if (this.origin !== undefined) resolve?.({ origin: this.origin, link: message.link });
        return;
      }
      case "host":
      case "stopped": return this.options.log(`client-core: ${message.type}`, message.type === "host" ? { status: message.state.status } : {});
      // A newer client-core may say more.
      default: return;
    }
  }

  private ready({ url, link }: Ready): void {
    this.origin = url;
    for (const id of this.links.keys()) this.send({ type: "issueLink", id });
    this.options.onReady({ origin: url, link });
  }
}
