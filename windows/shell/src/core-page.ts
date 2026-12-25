/**
 * The shell as one more page of client-core: it reads the settings its tray and windows follow, and opens a card a notice names. It signs
 * in with a one-time link like any window. The Host and its token stay behind client-core.
 */
import WebSocket from "ws";
import { PageClient } from "../../../web/client-core/src/page/client";
import type { CommandArgs, CommandName, CommandOutcome, Topic, TopicState } from "../../../web/client-core/src/page/protocol";
import type { Log } from "./log";

export class CorePage {
  private readonly client = new PageClient();
  private socket?: WebSocket;
  private whenOpen: Array<() => void> = [];

  constructor(private readonly log: Log) {}

  async connect(url: string, link: string): Promise<void> {
    this.disconnect();
    const response = await fetch(link);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    const key = /setItem\("[^"]+", "([^"]+)"\)/.exec(await response.text())?.[1];
    if (!cookie || !key) throw new Error(`client-core did not sign the shell in (${response.status})`);
    const socket = new WebSocket(`${url.replace(/^http/, "ws")}/pages`, { headers: { Cookie: cookie, Origin: url } });
    this.socket = socket;
    socket.on("open", () => {
      this.client.opened((text) => socket.send(text), key);
      for (const run of this.whenOpen.splice(0)) run();
    });
    socket.on("message", (data) => this.client.receive((data as Buffer).toString("utf8")));
    socket.on("error", (error) => this.log("the shell's page failed", { error: error.message }));
    socket.on("close", () => { if (this.socket === socket) this.client.closed(); });
  }

  disconnect(): void {
    const { socket } = this;
    this.socket = undefined;
    socket?.terminate();
    this.client.closed();
  }

  subscribe<T extends Topic>(topic: T, listener: (state: TopicState<T>) => void): () => void {
    return this.client.subscribe(topic, listener);
  }

  state<T extends Topic>(topic: T): TopicState<T> | undefined {
    return this.client.state(topic);
  }

  /** Waits for the connection: a click on a notice can be what started Picky. */
  async command<N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandOutcome<N>> {
    if (this.socket?.readyState !== WebSocket.OPEN) await new Promise<void>((resolve) => { this.whenOpen.push(resolve); });
    const outcome = await this.client.command(name, args);
    if (!outcome.ok) this.log("client-core refused the shell", { name, code: outcome.error.code, message: outcome.error.message });
    return outcome;
  }
}
